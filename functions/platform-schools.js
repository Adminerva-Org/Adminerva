"use strict";
/**
 * Owner-only tenant control plane. The first platform_admins/{uid} grant MUST
 * be installed out of band by a trusted operator; never bootstrap by email.
 */
const {getAuth}=require("firebase-admin/auth");
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError,checkedSchoolId,verifiedUid,platformAuthority,assertOrdinarySchoolIdentity,readStagedDemoBinding,DEMO_WINDOW_MAX_ACCOUNTS,DEMO_WINDOW_MINUTES,demoWindowBindings,demoWindowDuration,demoWindowIsOpen}=require("./tenant-access.js");
const {evaluateSchoolCutoverReadiness}=require("./school-cutover-readiness.js");
const {hasEligibleRegistration}=require("./school-roster-activation.js");
const {rosterEmailHash}=require("./school-roster-identity.js");
const {SCHEMA:CUTOVER_DECISION_SCHEMA,normalizeCutoverDecisions}=
 require("./school-cutover-policy.js");
function fail(code,message){throw new TenantAccessError(code,message)}
function phrase(value,min,max,label){
  if(typeof value!=="string"||value.trim().length<min||value.trim().length>max)
    fail("invalid-argument",label+" is missing or outside permitted length.");
  return value.trim();
}
function addSchoolAdminRole(roles){
  return [...new Set([...(Array.isArray(roles)?roles:[]),"school_admin"])];
}
function governanceRoleId(value){
  const role=String(value||"").trim().toLowerCase();
  if(!/^[a-z][a-z0-9-]{1,63}$/.test(role))
    fail("invalid-argument","Governance role ID must use 2–64 lowercase letters, digits or hyphens.");
  return role;
}
function isDemoTenant(data){return data?.tenantPurpose==="demo";}
function assertNonDemoActivation(data){
  if(isDemoTenant(data))fail("failed-precondition","Demo tenant activation is not available until isolation safeguards have been verified. Standard production and legacy pilot activation are not permitted.");
}
function assertDemoDesignation(data){
  if(data?.state!=="draft"||data.productionAuthorized!==false||data.compatibilityMode!=="v4_only"||
    data.provisioningMode!=="standard"||data.activatedAt||data.activatedByUid||data.pilot||data.tenantPurpose&&data.tenantPurpose!=="demo")
    fail("failed-precondition","Only a never-activated standard draft with no pilot history can be designated for demonstration.");
}
// Owner-only, read-only evidence for draft demo preparation. Not an admission decision.
async function demoOnboardingReview({db,auth,schoolId,schoolData,now=Date.now()}){
  assertDemoDesignation(schoolData);
  if(!isDemoTenant(schoolData))fail("failed-precondition","Select an explicitly designated demo draft.");
  const prefix="schools/"+schoolId+"/",names=["people","memberships","invitations","student_registrations"];
  const snapshots=await Promise.all(names.map(name=>db.collection(prefix+name).limit(101).get()));
  if(snapshots.some(snap=>snap.size>100||snap.docs.length>100))
    return {schoolId,coverage:"limited",accessEnabled:false};
  if(snapshots.some(snap=>snap.docs.some(doc=>doc.data()?.schoolId!==schoolId)))
    fail("failed-precondition","School record scope needs review before account preparation.");
  const [people,members,invites,registrations]=snapshots.map(snap=>snap.docs);
  const activePeople=new Map(people.filter(doc=>doc.data().status==="active").map(doc=>[doc.id,doc.data()]));
  const activeMembers=members.filter(doc=>doc.data().status==="active");
  const staff=[...activePeople.values()].filter(row=>row.kind==="staff"),students=[...activePeople.values()].filter(row=>row.kind==="student");
  const registeredStudents=new Set(registrations.filter(doc=>doc.data().status==="active"&&activePeople.get(doc.data().personId)?.kind==="student").map(doc=>doc.data().personId));
  const pending=invites.filter(doc=>doc.data().status==="pending");
  const validEmail=value=>typeof value==="string"&&value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)&&value===value.trim().toLowerCase();
  const pendingEmailCounts=new Map(),pendingPersonCounts=new Map();
  for(const doc of pending){
    const row=doc.data();pendingEmailCounts.set(row.email,(pendingEmailCounts.get(row.email)||0)+1);
    pendingPersonCounts.set(row.personId,(pendingPersonCounts.get(row.personId)||0)+1);
  }
  const registrationRows=registrations.map(doc=>doc.data());
  const studentPreparation={linked:0,registration_required:0,guardian_managed:0,registration_review:0,email_required:0,review_email:0};
  for(const [personId,person] of activePeople){
    if(person.kind!=="student")continue;
    studentPreparation[demoStudentPreparationState(person,registrationRows.filter(reg=>reg.personId===personId&&reg.status==="active"),schoolId,personId)]++;
  }
  const stagedLinks=members.filter(doc=>doc.data().status==="suspended"&&doc.data().demoPreparation?.status==="staged"),verificationCandidates=[];
  const stagedCounts={stagedStaffMemberships:0,stagedStudentMemberships:0,quarantinedStagedMemberships:0,stagedMembershipsRequiringReview:0};
  await Promise.all(stagedLinks.map(async doc=>{
    const row=doc.data(),person=activePeople.get(row.personId),role=row.roles?.length===1?row.roles[0]:null;
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(doc.id)||person?.authUid!==doc.id||row.demoPreparation.personId!==row.personId||
       !["teacher","registrar","student"].includes(role)||person.kind!==(role==="student"?"student":"staff")){
      stagedCounts.stagedMembershipsRequiringReview++;return;
    }
    const snap=await db.doc("platform_test_accounts/"+doc.id).get(),reservation=snap.exists?snap.data():null;
    if(reservation?.kind!=="demo"||reservation.uid!==doc.id||reservation.schoolId!==schoolId||reservation.personId!==row.personId||reservation.role!==role||reservation.staged!==true){
      stagedCounts.stagedMembershipsRequiringReview++;return;
    }
    if(reservation.status==="retired"){stagedCounts.quarantinedStagedMemberships++;return;}
    if(reservation.status!=="reserved"){stagedCounts.stagedMembershipsRequiringReview++;return;}
    stagedCounts[role==="student"?"stagedStudentMemberships":"stagedStaffMemberships"]++;
    verificationCandidates.push({uid:doc.id,role,displayName:String(person.displayName||row.displayName||"Prepared account").slice(0,140)});
  }));
  const counts={staffProfiles:staff.length,studentProfiles:students.length,linkedStaff:staff.filter(row=>Boolean(row.authUid)).length,
    linkedStudents:students.filter(row=>Boolean(row.authUid)).length,studentsWithActiveRegistration:registeredStudents.size,
    activeTeacherMemberships:activeMembers.filter(doc=>doc.data().roles?.includes?.("teacher")).length,
    activeStudentMemberships:activeMembers.filter(doc=>doc.data().roles?.includes?.("student")).length,
    activeAdminMemberships:activeMembers.filter(doc=>doc.data().roles?.includes?.("school_admin")).length,pendingInvitations:pending.length,
    ...stagedCounts};

  let invitationReview=null,staffCandidateReview=null;
  if(pending.length<=25){
    const verifiedReviews=new Set(),reviewUidCounts=new Map();
    for(const doc of pending){
      const uid=doc.data().demoAdmissionReview?.uid;
      if(typeof uid==="string"&&uid)reviewUidCounts.set(uid,(reviewUidCounts.get(uid)||0)+1);
    }
    const states=await Promise.all(pending.map(async doc=>{
      const row=doc.data(),person=activePeople.get(row.personId),expiry=row.expiresAt?.toMillis?.();
      if(!person||person.authUid||!validEmail(row.email)||!Number.isFinite(expiry)||
        pendingEmailCounts.get(row.email)!==1||pendingPersonCounts.get(row.personId)!==1||
        !((row.requestedRole==="student"&&person.kind==="student")||(["teacher","registrar"].includes(row.requestedRole)&&person.kind==="staff")))return "review";
      if(expiry<=now)return "expired";
      try{
        const account=await auth.getUserByEmail(row.email);
        if(!account?.uid||account.email?.toLowerCase()!==row.email)return "review";
        if(account.disabled)return "disabled";
        if(!account.emailVerified)return "emailUnverified";
        const review=row.demoAdmissionReview;
        if(review?.status==="prepared_only"&&review.uid===account.uid&&review.personId===row.personId&&review.role===row.requestedRole&&
           review.schoolRevision===schoolData.revision&&review.personRevision===(Number(person.revision)||1)&&review.invitationRevision===(Number(row.revision)||1)&&
           reviewUidCounts.get(account.uid)===1){
          try{
            assertDemoStaffCandidate({schoolId,school:schoolData,person,invitation:row,personId:row.personId,invitationId:doc.id,
              expectedSchoolRevision:schoolData.revision,expectedPersonRevision:Number(person.revision)||1,expectedInvitationRevision:Number(row.revision)||1,
              confirmEmail:row.email,now});
            verifiedReviews.add(row.personId);
          }catch{/* Invalid candidate evidence is never counted as current. */}
        }
        return "verifiedLogin";
      }catch(error){return error?.code==="auth/user-not-found"?"missingLogin":"unavailable";}
    }));
    invitationReview={missingLogin:0,emailUnverified:0,verifiedLogin:0,disabled:0,expired:0,review:0,unavailable:0};
    for(const state of states)invitationReview[state]++;
    staffCandidateReview={reviewedWithCurrentVerifiedLogin:verifiedReviews.size};
  }
  return {schoolId,schoolRevision:schoolData.revision,coverage:"bounded",accessEnabled:false,counts,invitationReview,staffCandidateReview,studentPreparation,
    verificationCandidates:verificationCandidates.sort((a,b)=>a.role.localeCompare(b.role)||a.displayName.localeCompare(b.displayName)||a.uid.localeCompare(b.uid))};
}


function assertDemoStaffCandidate({schoolId,school,person,invitation,personId,invitationId,expectedSchoolRevision,expectedPersonRevision,expectedInvitationRevision,confirmEmail,now=Date.now()}){
  assertDemoDesignation(school);
  if(!isDemoTenant(school)||school.revision!==expectedSchoolRevision)
    fail("failed-precondition","Select and refresh an explicitly designated demo draft.");
  if(!person||person.schoolId!==schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid||(Number(person.revision)||1)!==expectedPersonRevision)
    fail("failed-precondition","The active unlinked staff profile changed. Refresh the candidate.");
  if(!invitation||invitation.schoolId!==schoolId||invitation.personId!==personId||invitation.status!=="pending"||
    !["teacher","registrar"].includes(invitation.requestedRole)||(Number(invitation.revision)||1)!==expectedInvitationRevision||
    typeof invitation.email!=="string"||invitation.email!==confirmEmail||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(confirmEmail)||
    createHash("sha256").update(invitation.requestedRole+"\0"+confirmEmail).digest("hex").slice(0,48)!==invitationId||
    !Number.isFinite(invitation.expiresAt?.toMillis?.())||invitation.expiresAt.toMillis()<=now)
    fail("failed-precondition","The exact pending invitation, email or revision changed. Refresh before review.");
}
function assertCurrentDemoStaffReview({invitation,account,schoolRevision,personRevision,invitationRevision,personId}){
  const review=invitation?.demoAdmissionReview;
  if(!review||review.status!=="prepared_only"||review.uid!==account?.uid||review.personId!==personId||
    review.role!==invitation.requestedRole||review.schoolRevision!==schoolRevision||review.personRevision!==personRevision||
    review.invitationRevision!==invitationRevision)
    fail("failed-precondition","Record a current exact staff candidate review before staging the identity.");
}
function stagedDemoStaffMembership({schoolId,personId,invitationId,role,displayName,actorUid,now}){
  if(!["teacher","registrar"].includes(role))fail("invalid-argument","Only a reviewed staff role can be staged.");
  return {schoolId,personId,status:"suspended",roles:[role],displayName:String(displayName||"Staff").slice(0,140),
    revision:1,demoPreparation:{status:"staged",personId,invitationId},createdAt:now,createdByUid:actorUid,updatedAt:now,updatedByUid:actorUid};
}
function assertDemoCandidateIdentity({account,email,conflicts}){
  if(!account?.uid||typeof account.uid!=="string"||account.uid.includes("/")||account.email?.toLowerCase()!==email||account.disabled!==false||account.emailVerified!==true)
    fail("failed-precondition","Use the exact enabled, verified invitation login.");
  if(!Array.isArray(conflicts)||conflicts.some(Boolean))
    fail("failed-precondition","Existing institutional, test or privileged identity records need individual reconciliation.");
}
// Preparation only: detect competing canonical or legacy identity records.
// No role grant, account creation or claim. Read through the caller's transaction
// when recording staff review; all registry states (including archived) count.
async function demoIdentityHasConflicts(options){return Boolean(await demoIdentityConflictReason(options));}
async function demoIdentityConflictReason({db,read=ref=>ref.get(),schoolId,personId,invitationId=null,email,uid=null,matchingReservation=null}){
  checkedSchoolId(schoolId);
  if(typeof email!=="string"||email!==email.trim().toLowerCase()||email.length>254||
    !/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)||
    typeof personId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(personId)||
    (uid!==null&&(typeof uid!=="string"||!uid||uid.includes("/")||uid.length>128)))
    fail("failed-precondition","The exact synthetic identity requires individual review.");
  const registry=await read(db.collection("platform_schools").limit(101));
  if(!Array.isArray(registry.docs)||registry.size!==registry.docs.length||registry.size>100||
    !registry.docs.some(doc=>doc.id===schoolId)||new Set(registry.docs.map(doc=>doc.id)).size!==registry.size)
    fail("resource-exhausted","Complete a bounded school registry review before preparing this candidate.");
  for(const doc of registry.docs)checkedSchoolId(doc.id);
  const [legacyStaff,legacyPeople]=await Promise.all([
    read(db.doc("staff_access/"+email)),
    read(db.collection("students").where("email","==",email).limit(1))
  ]);
  if(legacyStaff.exists||legacyPeople.size>0)return "legacy_identity";
  if(uid!==null){
    const [index,platform,testAccount,legacyStudent,legacyRequest]=await Promise.all([
      read(db.collection("platform_users/"+uid+"/memberships").limit(1)),read(db.doc("platform_admins/"+uid)),
      read(db.doc("platform_test_accounts/"+uid)),read(db.doc("student_access/"+uid)),
      read(db.doc("account_requests/"+uid))
    ]);
    if(index.size>0)return "membership_conflict";
    if(platform.exists)return "platform_identity";
    if(testAccount.exists&&!(matchingReservation&&matchingDemoReservation(testAccount.data(),matchingReservation)))return "test_designation";
    if(legacyStudent.exists)return "legacy_identity";
    if(legacyRequest.exists&&!["pending","rejected"].includes(legacyRequest.data()?.status))return "legacy_request";
  }
  // Bound reads and avoid scanning student or staff directories in full.
  // A single competing invitation, roster hash, person link or membership is enough.
  for(let offset=0;offset<registry.docs.length;offset+=8){
    const checks=await Promise.all(registry.docs.slice(offset,offset+8).map(async school=>{
      const id=school.id,root="schools/"+id+"/",same=id===schoolId;
      const [invites,roster,...linked]=await Promise.all([
        read(db.collection(root+"invitations").where("email","==",email).limit(2)),
        read(db.collection(root+"people").where("activationEmailHash","==",rosterEmailHash(email)).limit(2)),
        ...(uid===null?[]:[read(db.collection(root+"people").where("authUid","==",uid).limit(1)),read(db.doc(root+"memberships/"+uid))])
      ]);
      // Only the selected existing invitation (staff) OR registered person
      // (student) is allowed. Historical/conflicting records require review.
      const badInvites=invites.docs.some(doc=>!same||invitationId===null||doc.id!==invitationId||
        doc.data()?.schoolId!==schoolId||doc.data()?.personId!==personId);
      const badRoster=roster.docs.some(doc=>!same||invitationId!==null||doc.id!==personId||doc.data()?.schoolId!==schoolId);
      return badInvites?"invitation_conflict":badRoster?"roster_conflict":uid!==null&&(linked[0].size>0||linked[1].exists)?"membership_conflict":null;
    }));
    const conflict=checks.find(Boolean);if(conflict)return conflict;
  }
  return null;
}
function currentDemoStaffReview({review,uid,personId,role,schoolRevision,personRevision,invitationRevision}){
  return Boolean(review?.status==="prepared_only"&&typeof uid==="string"&&uid&&review.uid===uid&&
    review.personId===personId&&review.role===role&&review.schoolRevision===schoolRevision&&
    review.personRevision===personRevision&&review.invitationRevision===invitationRevision);
}
function assertDemoStaffReservationReview(candidate,account){
  assertDemoStaffCandidate(candidate);
  assertDemoCandidateIdentity({account,email:candidate.confirmEmail,conflicts:[]});
  if(!currentDemoStaffReview({review:candidate.invitation.demoAdmissionReview,uid:account.uid,personId:candidate.personId,
    role:candidate.invitation.requestedRole,schoolRevision:candidate.expectedSchoolRevision,
    personRevision:candidate.expectedPersonRevision,invitationRevision:candidate.expectedInvitationRevision}))
    fail("failed-precondition","Record a current review of this exact verified staff login before reserving it.");
}
function matchingDemoReservation(row,{uid,schoolId,personId,invitationId,role,schoolRevision,personRevision,invitationRevision,emailHash}){
  return Boolean(row?.kind==="demo"&&row.status==="reserved"&&row.uid===uid&&row.schoolId===schoolId&&
    row.personId===personId&&row.invitationId===invitationId&&row.role===role&&row.emailHash===emailHash&&
    row.schoolRevision===schoolRevision&&row.personRevision===personRevision&&row.invitationRevision===invitationRevision);
}
async function demoStaffLoginReadiness(auth,email){
  try{
    const account=await auth.getUserByEmail(email);
    if(!account?.uid||account.email?.toLowerCase()!==email||typeof account.disabled!=="boolean"||typeof account.emailVerified!=="boolean")return "unavailable";
    return account.disabled?"disabled":account.emailVerified?"verified":"email_unverified";
  }catch(error){return error?.code==="auth/user-not-found"?"missing_login":"unavailable";}
}
const DEMO_STAFF_BLOCKERS=new Set(["legacy_identity","membership_conflict","platform_identity","test_designation","legacy_request","invitation_conflict","roster_conflict","login_unverified","candidate_changed","reservation_changed","review_changed","privileged_login"]);
function rejectDemoStaffCandidate(blocker,message){
  const error=new TenantAccessError("failed-precondition",message);error.demoStaffBlocker=blocker;throw error;
}
// Only explicit domain rejections from the exact candidate transaction are reportable.
// Unknown infrastructure, permission or receipt failures must remain uncertain.
function demoStaffBlockedReceipt(error,input,{schoolId,invitationId,action}){
  if(input.reportBlocked!==true||!(error instanceof TenantAccessError)||error.code!=="failed-precondition")return null;
  const messages={
    "Use the exact enabled, verified invitation login.":"login_unverified",
    "The exact invitation login could not be verified.":"login_unverified",
    "The active unlinked staff profile changed. Refresh the candidate.":"candidate_changed",
    "The exact pending invitation, email or revision changed. Refresh before review.":"candidate_changed",
    "Record a current review of this exact verified staff login before reserving it.":"review_changed",
    "Reserve the exact current demo-only login before staging.":"reservation_changed",
    "Privileged logins cannot be demo staff candidates.":"privileged_login",
    "Conflicting invitation history requires individual reconciliation.":"invitation_conflict",
    "Existing legacy request requires reconciliation.":"legacy_request"
  };
  const blocker=error.demoStaffBlocker||messages[error.message];
  if(!DEMO_STAFF_BLOCKERS.has(blocker))return null;
  return {schoolId,invitationId,revision:input.expectedInvitationRevision,action,status:"blocked",blocker,accessEnabled:false};
}
function explicitDemoStaffGrant(snapshot){return snapshot.exists&&snapshot.data()?.role==="platform_admin"&&snapshot.data()?.status==="active";}
async function listDemoStaffCandidates({db,auth,schoolId,schoolData,now=Date.now()}){
  assertDemoDesignation(schoolData);
  if(!isDemoTenant(schoolData))fail("failed-precondition","Select an explicitly designated demo draft.");
  const prefix="schools/"+schoolId+"/",snapshot=await db.collection(prefix+"invitations").where("status","==","pending").limit(51).get();
  if(snapshot.size>50)fail("resource-exhausted","Review pending invitations in smaller groups.");
  const rows=await Promise.all(snapshot.docs.map(async doc=>{
    const invitation=doc.data();
    if(invitation.schoolId!==schoolId||!["teacher","registrar"].includes(invitation.requestedRole)||! /^[A-Za-z0-9_-]{1,128}$/.test(invitation.personId||""))return null;
    const personSnap=await db.doc(prefix+"people/"+invitation.personId).get(),person=personSnap.data();
    const candidate={schoolId,school:schoolData,person,invitation,personId:invitation.personId,invitationId:doc.id,
      expectedSchoolRevision:schoolData.revision,expectedPersonRevision:Number(person?.revision)||1,expectedInvitationRevision:Number(invitation.revision)||1,
      confirmEmail:invitation.email,now};
    try{assertDemoStaffCandidate(candidate);}catch{return null;}
    const review=invitation.demoAdmissionReview,reviewed=currentDemoStaffReview({review,uid:review?.uid,personId:candidate.personId,role:invitation.requestedRole,
      schoolRevision:schoolData.revision,personRevision:candidate.expectedPersonRevision,invitationRevision:candidate.expectedInvitationRevision});
    let reservationState="none";
    if(typeof review?.uid==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(review.uid)){
      const designation=await db.doc("platform_test_accounts/"+review.uid).get();
      if(designation.exists)reservationState=reviewed&&matchingDemoReservation(designation.data(),{uid:review.uid,schoolId,personId:candidate.personId,
        invitationId:doc.id,role:invitation.requestedRole,schoolRevision:schoolData.revision,personRevision:candidate.expectedPersonRevision,
        invitationRevision:candidate.expectedInvitationRevision,emailHash:rosterEmailHash(invitation.email)})?"reserved":"review_required";
    }
    const loginState=await demoStaffLoginReadiness(auth,invitation.email);
    return {personId:candidate.personId,invitationId:doc.id,personRevision:candidate.expectedPersonRevision,invitationRevision:candidate.expectedInvitationRevision,
      displayName:String(person.displayName||"Staff").slice(0,140),email:invitation.email,role:invitation.requestedRole,reviewed,reservationState,loginState};
  }));
  return {schoolId,schoolRevision:schoolData.revision,accessEnabled:false,candidates:rows.filter(Boolean)};
}


// Read-only registration-linked preparation; a login is not school membership.
function assertDemoStudentPreparation({schoolId,school,person,personId,registrations,email,expectedSchoolRevision,expectedPersonRevision}){
  assertDemoDesignation(school);
  if(!isDemoTenant(school)||school.revision!==expectedSchoolRevision)
    fail("failed-precondition","Refresh the designated demo draft.");
  if(!person||person.schoolId!==schoolId||person.kind!=="student"||person.status!=="active"||person.authUid||
    (Number(person.revision)||1)!==expectedPersonRevision||person.accountResponsibility!=="student")
    fail("failed-precondition","Review the current unlinked student and account responsibility.");
  if(!Array.isArray(registrations)||!registrations.length||registrations.length>50||
    registrations.some(row=>row.schoolId!==schoolId||row.personId!==personId||row.status!=="active"||row.accountResponsibility!=="student"||row.studentEmailRequired!==true)||
    !hasEligibleRegistration(registrations,schoolId,personId))
    fail("failed-precondition","An eligible official student registration with consistent student-account responsibility is required.");
  if(typeof email!=="string"||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||person.activationEmailHash!==rosterEmailHash(email))
    fail("failed-precondition","The exact email must match the registered student activation identity.");
}
function demoStudentPreparationState(row,active,schoolId,personId){
  return row.authUid?"linked":!active.length?"registration_required":
    active.every(reg=>reg.schoolId===schoolId&&reg.accountResponsibility==="guardian"&&reg.studentEmailRequired===false)?"guardian_managed":
    row.accountResponsibility!=="student"||active.length>50||!hasEligibleRegistration(active,schoolId,personId)||
      active.some(reg=>reg.schoolId!==schoolId||reg.personId!==personId||reg.accountResponsibility!=="student"||reg.studentEmailRequired!==true)?"registration_review":
    !row.activationEmailHash?"email_required":"review_email";
}
async function listDemoStudentPreparation({db,schoolId,schoolData}){
  assertDemoDesignation(schoolData);
  if(!isDemoTenant(schoolData))fail("failed-precondition","Select an explicitly designated demo draft.");
  const prefix="schools/"+schoolId+"/";
  const [people,registrations]=await Promise.all([
    db.collection(prefix+"people").where("kind","==","student").limit(101).get(),
    db.collection(prefix+"student_registrations").where("status","==","active").limit(101).get()
  ]);
  if(people.size>100||registrations.size>100)fail("resource-exhausted","Review students in smaller groups.");
  if([...people.docs,...registrations.docs].some(doc=>doc.data()?.schoolId!==schoolId))
    fail("failed-precondition","Student directory scope requires review.");
  const rows=registrations.docs.map(doc=>doc.data());
  return {schoolId,schoolRevision:schoolData.revision,accessEnabled:false,students:people.docs.filter(doc=>doc.data().status==="active").map(doc=>{
    const row=doc.data(),active=rows.filter(reg=>reg.personId===doc.id);
    const state=demoStudentPreparationState(row,active,schoolId,doc.id);
    return {personId:doc.id,personRevision:Number(row.revision)||1,displayName:String(row.displayName||"Student").slice(0,140),state};
  })};
}

async function standardSetupStatus({db,schoolId,schoolData}){
  const prefix="schools/"+schoolId+"/";
  const firstAdminUid=schoolData.firstAdminUid||null;
  const [admin,profile,programs,years,terms,subjects,sections,offerings]=await Promise.all([
    firstAdminUid?db.doc(prefix+"memberships/"+firstAdminUid).get():Promise.resolve(null),
    db.doc(prefix+"configuration/profile").get(),
    db.collection(prefix+"academic_programs").where("status","==","active").limit(101).get(),
    db.collection(prefix+"academic_years").where("status","==","active").limit(101).get(),
    db.collection(prefix+"terms").where("status","==","active").limit(201).get(),
    db.collection(prefix+"subjects").where("status","==","active").limit(201).get(),
    db.collection(prefix+"sections").where("status","==","active").limit(201).get(),
    db.collection(prefix+"course_offerings").where("status","==","active").limit(201).get()
  ]);
  const firstAdminActive=Boolean(admin?.exists&&admin.data().schoolId===schoolId&&
    admin.data().status==="active"&&Array.isArray(admin.data().roles)&&
    admin.data().roles.includes("school_admin"));
  const owned=docs=>docs.filter(doc=>doc.data().schoolId===schoolId),
    activePrograms=owned(programs.docs),activeYears=owned(years.docs),activeTerms=owned(terms.docs),
    activeSubjects=owned(subjects.docs),activeSections=owned(sections.docs),activeOfferings=owned(offerings.docs),
    programMap=new Map(activePrograms.map(doc=>[doc.id,doc.data()])),
    yearMap=new Map(activeYears.map(doc=>[doc.id,doc.data()])),
    termMap=new Map(activeTerms.map(doc=>[doc.id,doc.data()])),
    subjectMap=new Map(activeSubjects.map(doc=>[doc.id,doc.data()])),
    sectionMap=new Map(activeSections.map(doc=>[doc.id,doc.data()]));
  const coherentOffering=activeOfferings.find(doc=>{
    const row=doc.data(),program=programMap.get(row.programId),year=yearMap.get(row.yearId),
      term=termMap.get(row.termId),subject=subjectMap.get(row.subjectId),section=sectionMap.get(row.sectionId);
    return Boolean(program&&year&&term&&subject&&section&&
      term.yearId===row.yearId&&term.programId===row.programId&&
      section.programId===row.programId);
  })||null;
  const catalogCapped=programs.size===101||years.size===101||terms.size===201||
    subjects.size===201||sections.size===201||offerings.size===201;
  const profileReady=Boolean(profile?.exists&&profile.data().schoolId===schoolId&&Number(profile.data().revision)>=1);
  const checks=[
    {id:"school_registered",ok:true,label:"School registered",detail:"The institution tenant exists."},
    {id:"school_admin",ok:firstAdminActive,label:"School Administrator assigned",
      detail:firstAdminActive?"The first School Administrator is active.":"Assign a verified School Administrator."},
    {id:"school_profile",ok:profileReady,label:"School profile saved",
      detail:profileReady?"Canonical institution profile is saved.":"Save the official school profile, contact details and timezone."},
    {id:"academic_year",ok:activeYears.length>0,label:"School year configured",
      detail:activeYears.length?"At least one active school year is configured.":"Create the school year."},
    {id:"program",ok:activePrograms.length>0,label:"Division / program configured",
      detail:activePrograms.length?"At least one active division or program is configured.":"Create at least one division or program."},
    {id:"period",ok:activeTerms.length>0,label:"Academic period configured",
      detail:activeTerms.length?"At least one active academic period is configured.":"Create the current quarter, term or semester."},
    {id:"subject",ok:activeSubjects.length>0,label:"Subject configured",
      detail:activeSubjects.length?"The active subject catalog is available.":"Create at least one subject."},
    {id:"section",ok:activeSections.length>0,label:"Section configured",
      detail:activeSections.length?"The active section catalog is available.":"Create at least one section."},
    {id:"offering",ok:Boolean(coherentOffering),label:"Coherent course offering configured",
      detail:coherentOffering
        ?"At least one active class offering points to an active, matching year, period, program, subject and section."
        :activeOfferings.length
          ?"Active class offerings exist, but none of the reviewed offerings has a fully active and internally consistent academic context."
          :"Connect a subject, section and academic period in a course offering."}
  ];
  if(isDemoTenant(schoolData))checks.push({id:"demo_isolation",ok:false,label:"Demo activation safeguards",
    detail:"Demonstration tenant. Production activation is blocked; reporting, communications and test-account isolation must be verified before controlled demo access."});
  if(catalogCapped)checks.push({
    id:"setup_review_capacity",ok:false,label:"Setup validation capacity",
    detail:"The draft school already exceeds the bounded setup-validation sample. Reduce duplicate setup records or use a paginated activation review before production authorization."
  });
  return {schoolId,ready:checks.every(check=>check.ok),checks,firstAdminUid,firstAdminActive,
    coherentOfferingId:coherentOffering?.id||null,
    state:schoolData.state,tenantPurpose:schoolData.tenantPurpose||null,compatibilityMode:schoolData.compatibilityMode||"legacy_allowed",
    provisioningMode:schoolData.provisioningMode||
      ((schoolData.compatibilityMode||"legacy_allowed")==="v4_only"?"standard":"legacy_migration")};
}
async function ownerContext({db,request}) {
  const uid=verifiedUid(request),authority=await platformAuthority({db,request});
  if(!authority.platformAdmin)
    fail("permission-denied","Only a verified platform administrator may manage institutions.");
  return uid;
}
const requiredAttestations=[
  "institutionalDataAuthority","provenanceVerified","calendarConfigured","privacyPolicyApproved"
];
const MCS_CUTOVER_PACKAGE_SCHEMA="adminerva-v4-mcs-cutover-package-v1";
const MCS_CUTOVER_PACKAGE_MAX_AGE_MS=24*60*60*1000;
const MCS_ARTIFACT_SCHEMAS={
  mirrorReceipt:"adminerva-v4-mcs-mirror-receipt-v1",
  mirrorReconciliation:"adminerva-v4-mcs-mirror-reconciliation-v1",
  foundationReceipt:"adminerva-v4-mcs-canonical-foundation-receipt-v1",
  academicAccessReceipt:"adminerva-v4-mcs-canonical-academic-access-receipt-v1",
  assessmentReceipt:"adminerva-v4-mcs-canonical-assessment-receipt-v1",
  evidenceGradeReceipt:"adminerva-v4-mcs-canonical-evidence-grade-receipt-v1",
  planningReceipt:"adminerva-v4-mcs-canonical-planning-receipt-v1",
  planningSupportReceipt:"adminerva-v4-mcs-canonical-planning-support-receipt-v1",
  practiceReceipt:"adminerva-v4-mcs-canonical-practice-receipt-v1"
};
function validateMcsCutoverPackage(value){
  if(!value||typeof value!=="object"||Array.isArray(value)||
     value.schema!==MCS_CUTOVER_PACKAGE_SCHEMA||value.schoolId!=="mcs-manila"||
     value.readOnly!==true||value.readyForCompatibilitySwitch!==true||
     !Array.isArray(value.blockers)||value.blockers.length)
    fail("invalid-argument","Use a successful MCS cutover package generated by the 4.0 operator validator.");
  if(!/^[a-f0-9]{64}$/.test(String(value.artifactSetSha256||"")))
    fail("invalid-argument","The cutover package artifact-set digest is invalid.");
  const generated=Date.parse(value.generatedAt);
  if(!Number.isFinite(generated)||generated>Date.now()+5*60*1000||
     Date.now()-generated>MCS_CUTOVER_PACKAGE_MAX_AGE_MS)
    fail("failed-precondition","Generate a fresh MCS cutover package within 24 hours of recording it.");
  const safety=value.safety||{};
  if(safety.writesPerformed!==false||safety.rolesGranted!==false||
     safety.compatibilityChanged!==false||safety.deploymentPerformed!==false||
     safety.releasePublished!==false)
    fail("invalid-argument","Cutover package safety markers are invalid.");
  for(const [name,schema] of Object.entries(MCS_ARTIFACT_SCHEMAS)){
    const artifact=value.artifacts?.[name];
    if(!artifact||artifact.schema!==schema||artifact.complete!==true||
       !/^[a-f0-9]{64}$/.test(String(artifact.sha256||""))||
       !Array.isArray(artifact.blockers)||artifact.blockers.length)
      fail("failed-precondition","Cutover package artifact is incomplete or invalid: "+name);
  }
  if(value.liveReadiness?.ready!==true||value.liveReadiness?.compatibilityMode!=="legacy_allowed")
    fail("failed-precondition","The cutover package was not generated from a ready legacy-compatible MCS state.");
  return {
    packageSha256:createHash("sha256").update(JSON.stringify(value)).digest("hex"),
    artifactSetSha256:value.artifactSetSha256,
    generatedAt:value.generatedAt,
    artifactSchemas:Object.fromEntries(Object.entries(MCS_ARTIFACT_SCHEMAS)),
    artifactSha256:Object.fromEntries(Object.keys(MCS_ARTIFACT_SCHEMAS)
      .map(name=>[name,value.artifacts[name].sha256]))
  };
}
function createPlatformSchoolService({db,auth=getAuth()}) {
  return async request=>{
    const uid=await ownerContext({db,request}),input=request.data||{};
    const action=input.action;
    if(action==="list") {
      const snap=await db.collection("platform_schools").orderBy("displayName").limit(100).get();
      return {schools:snap.docs.map(doc=>({
        schoolId:doc.id,displayName:doc.data().displayName,state:doc.data().state,
        dataLocation:doc.data().dataLocation,revision:doc.data().revision,
        compatibilityMode:doc.data().compatibilityMode||"legacy_allowed",
        provisioningMode:doc.data().provisioningMode||
          ((doc.data().compatibilityMode||"legacy_allowed")==="v4_only"?"standard":"legacy_migration"),
        productionAuthorized:doc.data().productionAuthorized===true,
        tenantPurpose:doc.data().tenantPurpose||null,
        archivedFromState:doc.data().archivedFromState||null,
        pilot:doc.data().pilot?{
          status:doc.data().pilot.status||null,
          scopeReference:doc.data().pilot.scopeReference||null
        }:null
      }))};
    }
    if(action==="list_governance_roles"){
      const snap=await db.collection("platform_governance_roles").orderBy("displayName").limit(100).get();
      return {roles:snap.docs.map(doc=>({
        roleId:doc.id,displayName:doc.data().displayName,description:doc.data().description||"",
        status:doc.data().status||"active",revision:Number(doc.data().revision)||1
      }))};
    }
    if(action==="create_governance_role"){
      const roleId=governanceRoleId(input.roleId),
        displayName=phrase(input.displayName,3,120,"Governance role name"),
        description=typeof input.description==="string"?input.description.trim().slice(0,500):"",
        ref=db.doc("platform_governance_roles/"+roleId),auditRef=db.collection("platform_audit").doc();
      await db.runTransaction(async tx=>{
        if((await tx.get(ref)).exists)fail("already-exists","That governance role already exists.");
        const now=FieldValue.serverTimestamp();
        tx.create(ref,{displayName,description,status:"active",revision:1,
          createdByUid:uid,createdAt:now,updatedAt:now});
        tx.create(auditRef,{actorUid:uid,action:"platform_governance_role_created",
          roleId,displayName,createdAt:now});
      });
      return {roleId,displayName,status:"active"};
    }
    if(["update_governance_role","archive_governance_role","restore_governance_role"].includes(action)){
      const roleId=governanceRoleId(input.roleId),ref=db.doc("platform_governance_roles/"+roleId),
        expectedRevision=Number(input.expectedRevision),
        auditRef=db.collection("platform_audit").doc(),
        restoring=action==="restore_governance_role",
        archiving=action==="archive_governance_role";
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the governance role before changing it.");
      const displayName=action==="update_governance_role"?
        phrase(input.displayName,3,120,"Governance role name"):null;
      const description=action==="update_governance_role"&&typeof input.description==="string"?
        input.description.trim().slice(0,500):null;
      const reason=action==="update_governance_role"?null:phrase(input.reason,12,500,"Governance lifecycle reason");
      let assignmentRefs=[];
      if(archiving){
        const schools=await db.collection("platform_schools").limit(101).get();
        if(schools.size===101)
          fail("resource-exhausted","Governance-role archive review requires paginated school discovery before this role can be retired safely.");
        assignmentRefs=schools.docs.map(school=>db.doc("platform_schools/"+school.id+"/governance_roles/"+roleId));
      }
      let result;
      await db.runTransaction(async tx=>{
        const [current,...assignments]=await Promise.all([tx.get(ref),...assignmentRefs.map(item=>tx.get(item))]);
        if(!current.exists)fail("not-found","The governance role does not exist.");
        const data=current.data(),revision=Number(data.revision)||1;
        if(revision!==expectedRevision)
          fail("failed-precondition","This governance role changed after you opened it. Refresh before saving.");
        if(action==="update_governance_role"&&data.status!=="active")
          fail("failed-precondition","Restore this governance role before editing it.");
        if(archiving&&data.status!=="active")
          fail("failed-precondition","Only an active governance role can be archived.");
        if(restoring&&data.status!=="archived")
          fail("failed-precondition","Only an archived governance role can be restored.");
        if(archiving){
          const activeSchools=assignments.filter(item=>item.exists&&item.data().status==="active")
            .map(item=>String(item.data().schoolId||"").slice(0,80)).filter(Boolean);
          if(activeSchools.length)
            fail("failed-precondition","End this governance role's active school assignments before archiving the role definition. Active in: "+
              activeSchools.slice(0,8).join(", ")+(activeSchools.length>8?" and "+(activeSchools.length-8)+" more school(s).":"."));
        }
        const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
        if(action==="update_governance_role")
          tx.update(ref,{displayName,description,revision:nextRevision,updatedByUid:uid,updatedAt:now});
        else if(archiving)
          tx.update(ref,{status:"archived",archiveReason:reason,archivedByUid:uid,archivedAt:now,
            revision:nextRevision,updatedByUid:uid,updatedAt:now});
        else
          tx.update(ref,{status:"active",restoreReason:reason,restoredByUid:uid,restoredAt:now,
            revision:nextRevision,updatedByUid:uid,updatedAt:now});
        tx.create(auditRef,{actorUid:uid,action:action==="update_governance_role"?
          "platform_governance_role_updated":archiving?
            "platform_governance_role_archived":"platform_governance_role_restored",
          roleId,...(reason?{reason}:{}),createdAt:now});
        result={roleId,status:archiving?"archived":"active",revision:nextRevision,
          ...(displayName?{displayName}:{})};
      });
      return result;
    }
    const schoolId=checkedSchoolId(input.schoolId),schoolRef=db.doc("platform_schools/"+schoolId);
    const auditRef=db.collection("platform_audit").doc();
    const cutoverDecisionRef=db.doc("platform_schools/"+schoolId+"/private_config/cutover_decisions");
    if(action==="list_school_audit"){
      const [platformSnap,assistSnap]=await Promise.all([
        db.collection("platform_audit").where("schoolId","==",schoolId).limit(101).get(),
        db.collection("platform_admin_assistance_audit").where("schoolId","==",schoolId).limit(101).get()
      ]);
      if(platformSnap.size===101||assistSnap.size===101)
        fail("resource-exhausted","School platform audit history requires pagination.");
      const normalize=(doc,source)=>{
        const row=doc.data(),detail={};
        for(const key of ["reason","roleId","mode","scopeReference","targetUid"]){
          if(typeof row[key]==="string"&&row[key])detail[key]=row[key].slice(0,key==="reason"?500:160);
        }
        return {
          auditId:source+":"+doc.id,source,
          action:String(row.action||"platform_change").slice(0,120),
          actorUid:String(row.actorUid||"").slice(0,128),
          createdAt:row.createdAt?.toMillis?.()||0,detail
        };
      };
      const combined=[
        ...platformSnap.docs.map(doc=>normalize(doc,"platform")),
        ...assistSnap.docs.map(doc=>normalize(doc,"assist"))
      ].sort((a,b)=>b.createdAt-a.createdAt);
      return {schoolId,events:combined.slice(0,50),truncated:combined.length>50};
    }
    if(action==="list_school_governance_roles"){
      const snap=await db.collection("platform_schools/"+schoolId+"/governance_roles").limit(100).get();
      return {schoolId,roles:snap.docs.map(doc=>({
        roleId:doc.id,status:doc.data().status||"active",
        assignedAt:doc.data().assignedAt?.toMillis?.()||null,
        endedAt:doc.data().endedAt?.toMillis?.()||null,
        revision:Number(doc.data().revision)||1
      }))};
    }
    if(action==="assign_governance_role"){
      const roleId=governanceRoleId(input.roleId),reason=phrase(input.reason,12,500,"Assignment reason"),
        roleRef=db.doc("platform_governance_roles/"+roleId),
        assignmentRef=db.doc("platform_schools/"+schoolId+"/governance_roles/"+roleId);
      await db.runTransaction(async tx=>{
        const [school,role,assignment]=await Promise.all([tx.get(schoolRef),tx.get(roleRef),tx.get(assignmentRef)]);
        if(!school.exists||!["draft","pilot","active","suspended"].includes(school.data().state))
          fail("failed-precondition","The school must exist and must not be archived.");
        if(!role.exists||role.data().status!=="active")
          fail("failed-precondition","Choose an active platform governance role.");
        if(assignment.exists)
          fail("failed-precondition",assignment.data().status==="active"
            ?"This governance role is already active for the selected school."
            :"This governance assignment already has history. Use Restore assignment instead of overwriting it.");
        const now=FieldValue.serverTimestamp();
        tx.create(assignmentRef,{schoolId,roleId,status:"active",revision:1,
          assignedByUid:uid,assignedAt:now,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_governance_role_assigned",
          roleId,reason,createdAt:now});
      });
      return {schoolId,roleId,status:"active",revision:1};
    }
    if(["end_governance_role_assignment","restore_governance_role_assignment"].includes(action)){
      const roleId=governanceRoleId(input.roleId),expectedRevision=Number(input.expectedRevision),
        reason=phrase(input.reason,12,500,"Governance assignment lifecycle reason"),
        assignmentRef=db.doc("platform_schools/"+schoolId+"/governance_roles/"+roleId),
        roleRef=db.doc("platform_governance_roles/"+roleId),
        restoring=action==="restore_governance_role_assignment";
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the governance assignment before changing it.");
      let result;
      await db.runTransaction(async tx=>{
        const [school,assignment,role]=await Promise.all([
          tx.get(schoolRef),tx.get(assignmentRef),restoring?tx.get(roleRef):Promise.resolve(null)
        ]);
        if(!school.exists)fail("not-found","The school does not exist.");
        if(!assignment.exists||assignment.data().schoolId!==schoolId)
          fail("not-found","The governance assignment does not exist for this school.");
        const data=assignment.data(),revision=Number(data.revision)||1;
        if(revision!==expectedRevision)
          fail("failed-precondition","This governance assignment changed after you opened it. Refresh before saving.");
        if(restoring){
          if(data.status!=="ended")fail("failed-precondition","Only an ended governance assignment can be restored.");
          if(!role?.exists||role.data().status!=="active")
            fail("failed-precondition","Restore the platform governance role definition before restoring this school assignment.");
        }else if(data.status!=="active")
          fail("failed-precondition","Only an active governance assignment can be ended.");
        const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
        tx.update(assignmentRef,restoring?{
          status:"active",restoredByUid:uid,restoredAt:now,restoreReason:reason,
          revision:nextRevision,updatedByUid:uid,updatedAt:now
        }:{
          status:"ended",endedByUid:uid,endedAt:now,endReason:reason,
          revision:nextRevision,updatedByUid:uid,updatedAt:now
        });
        tx.create(auditRef,{schoolId,actorUid:uid,roleId,
          action:restoring?"school_governance_role_restored":"school_governance_role_ended",
          reason,createdAt:now});
        result={schoolId,roleId,status:restoring?"active":"ended",revision:nextRevision};
      });
      return result;
    }


    if(["list_demo_student_preparation","review_demo_student_email","stage_demo_student_identity"].includes(action)){
      const staging=action==="stage_demo_student_identity";
      const actorGrant=await db.doc("platform_admins/"+uid).get();
      if(!actorGrant.exists||actorGrant.data()?.role!=="platform_admin"||actorGrant.data()?.status!=="active")
        fail("permission-denied","An explicit active System Administrator grant is required.");
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      if(action==="list_demo_student_preparation")return listDemoStudentPreparation({db,schoolId,schoolData:school.data()});
      const personId=phrase(input.personId,1,128,"Student person ID"),email=phrase(input.email,3,254,"Exact registered student email").toLowerCase();
      if(!/^[A-Za-z0-9_-]+$/.test(personId)||!Number.isSafeInteger(input.expectedSchoolRevision)||input.expectedSchoolRevision<1||
        !Number.isSafeInteger(input.expectedPersonRevision)||input.expectedPersonRevision<1||input.confirmSyntheticOnly!==true)
        fail("invalid-argument","Review the current synthetic student profile first.");
      const prefix="schools/"+schoolId+"/";
      const personRef=db.doc(prefix+"people/"+personId);
      const validate=async(read=ref=>ref.get())=>{
        const [s,p,regs,matches,grant]=await Promise.all([read(schoolRef),read(personRef),
          read(db.collection(prefix+"student_registrations").where("personId","==",personId).where("status","==","active").limit(51)),
          read(db.collection(prefix+"people").where("activationEmailHash","==",rosterEmailHash(email)).limit(3)),
          read(db.doc("platform_admins/"+uid))]);
        if(!grant.exists||grant.data()?.role!=="platform_admin"||grant.data()?.status!=="active")fail("permission-denied","System Administrator authority changed.");
        assertDemoStudentPreparation({schoolId,school:s.data(),person:p.data(),personId,registrations:regs.docs.map(doc=>doc.data()),email,
          expectedSchoolRevision:input.expectedSchoolRevision,expectedPersonRevision:input.expectedPersonRevision});
        if(matches.size!==1||matches.docs[0]?.id!==personId)
          fail("failed-precondition","Duplicate or inconsistent roster activation identity requires review.");
        return {person:p.data(),registrations:regs.docs};
      };
      await validate();
      let state="unavailable",account=null;
      try{account=await auth.getUserByEmail(email);}
      catch(error){if(error?.code==="auth/user-not-found")state="missing_login";}
      if(account){
        if(account.email?.toLowerCase()!==email||!account.uid||account.uid.includes("/"))state="identity_review";
        else if(account.disabled)state="disabled";
        else if(!account.emailVerified)state="email_unverified";
        else{
          const authority=await platformAuthority({db,request:{auth:{uid:account.uid,token:{email:account.email,email_verified:true}}}});
          state=authority.platformAdmin?"identity_review":"verified_login";
        }
      }
      if(staging){
        const reason=phrase(input.reason,12,500,"Synthetic student staging reason");
        if(state!=="verified_login"||!account||!/^[A-Za-z0-9_-]{1,128}$/.test(account.uid)||email==="josephsixson@mcstayuman.edu.ph")
          fail("failed-precondition","An exact enabled verified synthetic login without privileged identity is required.");
        const targetUid=account.uid;
        await db.runTransaction(async tx=>{
          const read=ref=>tx.get(ref),{person,registrations}=await validate(read);
          const conflict=await demoIdentityHasConflicts({db,read,schoolId,personId,email,uid:targetUid});
          const legacyRequest=await read(db.doc("account_requests/"+targetUid));
          assertDemoCandidateIdentity({account,email,conflicts:[conflict,legacyRequest.exists]});
          // Link only canonical registration records, preserving all registration/enrollment history.
          const now=FieldValue.serverTimestamp(),revision=input.expectedPersonRevision+1;
          const preparation={status:"staged",personId,registrationIds:registrations.map(doc=>doc.id).sort()};
          tx.create(db.doc("platform_test_accounts/"+targetUid),{uid:targetUid,kind:"demo",status:"reserved",staged:true,
            schoolId,personId,role:"student",emailHash:rosterEmailHash(email),schoolRevision:input.expectedSchoolRevision,
            personRevision:revision,registrationIds:preparation.registrationIds,revision:1,createdByUid:uid,createdAt:now,updatedByUid:uid,updatedAt:now});
          const membership={schoolId,personId,status:"suspended",roles:["student"],revision:1,
            displayName:String(person.displayName||"Student").slice(0,140),demoPreparation:preparation,createdAt:now,createdByUid:uid,updatedAt:now,updatedByUid:uid};
          tx.create(db.doc(prefix+"memberships/"+targetUid),membership);
          tx.create(db.doc("platform_users/"+targetUid+"/memberships/"+schoolId),{
            schoolId,status:"suspended",roles:["student"],revision:1,demoPreparation:preparation,updatedAt:now});
          tx.update(personRef,{authUid:targetUid,revision,linkedAt:now,updatedAt:now,updatedByUid:uid});
          for(const registration of registrations)tx.update(registration.ref,{
            accountLinked:true,revision:(Number(registration.data().revision)||1)+1,updatedAt:now,updatedByUid:uid});
          tx.create(auditRef,{schoolId,actorUid:uid,targetUid,personId,action:"demo_student_identity_staged",reason,revision,createdAt:now});
        });
        return {schoolId,personId,personRevision:input.expectedPersonRevision+1,schoolRevision:input.expectedSchoolRevision,state:"staged",accessEnabled:false};
      }
      if(["missing_login","verified_login"].includes(state)){
        if(await demoIdentityHasConflicts({db,schoolId,personId,email,uid:account?.uid||null}))state="identity_review";
      }
      const {person}=await validate();
      return {schoolId,personId,personRevision:Number(person.revision)||1,schoolRevision:input.expectedSchoolRevision,state,accessEnabled:false};
    }
    if(action==="list_demo_staff_candidates"){
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      const grant=await db.doc("platform_admins/"+uid).get();
      const result=await listDemoStaffCandidates({db,auth,schoolId,schoolData:school.data()});
      return {...result,completionMode:"atomic_v1",stagingAuthority:explicitDemoStaffGrant(grant)?"explicit_active":"explicit_grant_required"};
    }
    if(["record_demo_staff_candidate","reserve_demo_staff_identity","stage_demo_staff_candidate","complete_demo_staff_candidate"].includes(action)){
      const atomic=action==="complete_demo_staff_candidate",staging=atomic||action==="stage_demo_staff_candidate",reserving=action==="reserve_demo_staff_identity";
      const reason=phrase(input.reason,12,500,"Synthetic account review reason"),confirmEmail=phrase(input.confirmEmail,3,254,"Exact invitation email").toLowerCase();
      const personId=phrase(input.personId,1,128,"Staff person ID"),invitationId=phrase(input.invitationId,48,48,"Invitation ID");
      if(!/^[A-Za-z0-9_-]+$/.test(personId)||!/^[a-f0-9]{48}$/.test(invitationId)||input.confirmSyntheticOnly!==true)
        fail("invalid-argument","Confirm the specific synthetic-only staff candidate.");
      for(const key of ["expectedSchoolRevision","expectedPersonRevision","expectedInvitationRevision"])
        if(!Number.isSafeInteger(input[key])||input[key]<1)fail("invalid-argument","Refresh the candidate before review.");
      const prefix="schools/"+schoolId+"/",personRef=db.doc(prefix+"people/"+personId),inviteRef=db.doc(prefix+"invitations/"+invitationId);
      try{
      const [school,person,invitation]=await Promise.all([schoolRef.get(),personRef.get(),inviteRef.get()]);
      const candidate=(s,p,i)=>({schoolId,school:s.data(),person:p.data(),invitation:i.data(),personId,invitationId,confirmEmail,
        expectedSchoolRevision:input.expectedSchoolRevision,expectedPersonRevision:input.expectedPersonRevision,expectedInvitationRevision:input.expectedInvitationRevision});
      const validate=(s,p,i)=>assertDemoStaffCandidate(candidate(s,p,i));
      validate(school,person,invitation);
      let account;
      try{account=await auth.getUserByEmail(confirmEmail);}catch(error){
        if(error?.code==="auth/user-not-found")fail("failed-precondition","The exact invitation login could not be verified.");
        fail("unavailable","The invitation login verification could not finish.");
      }
      assertDemoCandidateIdentity({account,email:confirmEmail,conflicts:[]});
      const targetUid=account.uid;
      if((staging||reserving)&&!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid))fail("failed-precondition","Unsupported demo identity UID.");
      if(!atomic&&(staging||reserving))assertDemoStaffReservationReview(candidate(school,person,invitation),account);
      // The existing platform authority resolver also recognizes the verified legacy owner.
      const targetAuthority=await platformAuthority({db,request:{auth:{uid:targetUid,token:{email:account.email,email_verified:true}}}});
      if(targetAuthority.platformAdmin)fail("failed-precondition","Privileged logins cannot be demo staff candidates.");
      const revision=input.expectedInvitationRevision+1;
      await db.runTransaction(async tx=>{
        const [s,p,i,actorGrant,byEmail,byPerson]=await Promise.all([
          tx.get(schoolRef),tx.get(personRef),tx.get(inviteRef),tx.get(db.doc("platform_admins/"+uid)),
          tx.get(db.collection(prefix+"invitations").where("email","==",confirmEmail).limit(51)),
          tx.get(db.collection(prefix+"invitations").where("personId","==",personId).limit(51))
        ]);
        // New candidate review requires an explicit active platform grant, not a school administrator or an email-only owner fallback.
        if(!explicitDemoStaffGrant(actorGrant))
          fail("permission-denied","An explicit active System Administrator grant is required for demo candidate review.");
        validate(s,p,i);
        if(!atomic&&(staging||reserving))assertDemoStaffReservationReview(candidate(s,p,i),account);
        if([byEmail,byPerson].some(snap=>snap.size!==1||snap.docs[0]?.id!==invitationId))
          fail("failed-precondition","Conflicting invitation history requires individual reconciliation.");
        const reservationRef=db.doc("platform_test_accounts/"+targetUid);
        const reservationKey={uid:targetUid,schoolId,personId,invitationId,role:i.data().requestedRole,emailHash:rosterEmailHash(confirmEmail),
          schoolRevision:input.expectedSchoolRevision,personRevision:input.expectedPersonRevision,invitationRevision:input.expectedInvitationRevision};
        const designation=await tx.get(reservationRef);
        if(atomic){
          // A prior review or lease is never silently transferred to another UID.
          // Resume exact previously reviewed/reserved records, or complete a fresh
          // invitation in the same transaction without an intermediate partial write.
          if(i.data().demoAdmissionReview||designation.exists)assertDemoStaffReservationReview(candidate(s,p,i),account);
          if(designation.exists&&(!matchingDemoReservation(designation.data(),reservationKey)||designation.data().staged===true))
            fail("failed-precondition","Reserve the exact current demo-only login before staging.");
        }else if(staging&&(!designation.exists||!matchingDemoReservation(designation.data(),reservationKey)||designation.data().staged===true))
          fail("failed-precondition","Reserve the exact current demo-only login before staging.");
        const conflict=await demoIdentityConflictReason({db,read:ref=>tx.get(ref),schoolId,personId,invitationId,email:confirmEmail,uid:targetUid,
          matchingReservation:staging&&designation.exists?reservationKey:null});
        if(conflict)rejectDemoStaffCandidate(conflict,"Existing institutional, test or privileged identity records need individual reconciliation.");
        assertDemoCandidateIdentity({account,email:confirmEmail,conflicts:[]});
        if(staging||reserving){
          const legacyRequest=await tx.get(db.doc("account_requests/"+targetUid));
          if(legacyRequest.exists)fail("failed-precondition","Existing legacy request requires reconciliation.");
        }
        const now=FieldValue.serverTimestamp();
        if(reserving){
          // Same transaction as conflict review; create is a unique UID lease,
          // not an invitation acceptance or role grant. No person link is changed.
          tx.create(db.doc("platform_test_accounts/"+targetUid),{uid:targetUid,kind:"demo",status:"reserved",schoolId,personId,invitationId,
            role:i.data().requestedRole,emailHash:rosterEmailHash(confirmEmail),schoolRevision:input.expectedSchoolRevision,
            personRevision:input.expectedPersonRevision,invitationRevision:input.expectedInvitationRevision,
            revision:1,createdByUid:uid,createdAt:now,updatedByUid:uid,updatedAt:now});
          tx.create(auditRef,{schoolId,actorUid:uid,targetUid,personId,invitationId,action:"demo_staff_identity_reserved",reason,revision:1,createdAt:now});
          return;
        }
        if(staging){
          const role=i.data().requestedRole,membership=stagedDemoStaffMembership({schoolId,personId,invitationId,role,displayName:p.data().displayName,actorUid:uid,now});
          const stagedReservation={staged:true,personRevision:input.expectedPersonRevision+1,invitationRevision:revision,
            revision:designation.exists?(Number(designation.data().revision)||1)+1:1,updatedByUid:uid,updatedAt:now};
          if(designation.exists)tx.update(reservationRef,stagedReservation);
          else tx.create(reservationRef,{...reservationKey,kind:"demo",status:"reserved",createdByUid:uid,createdAt:now,...stagedReservation});
          tx.create(db.doc(prefix+"memberships/"+targetUid),membership);
          tx.create(db.doc("platform_users/"+targetUid+"/memberships/"+schoolId),{schoolId,status:"suspended",roles:[role],revision:1,demoPreparation:membership.demoPreparation,updatedAt:now});
          tx.update(personRef,{authUid:targetUid,revision:input.expectedPersonRevision+1,updatedAt:now,updatedByUid:uid});
          tx.update(inviteRef,{status:"demo_staged",stagedUid:targetUid,stagedByUid:uid,stagedAt:now,revision,
            demoAdmissionReview:{uid:targetUid,personId,role,schoolRevision:input.expectedSchoolRevision,reviewedByUid:uid,reviewedAt:now,...i.data().demoAdmissionReview,status:"staged",invitationRevision:revision,personRevision:input.expectedPersonRevision+1},updatedAt:now,updatedByUid:uid});
          tx.create(auditRef,{schoolId,actorUid:uid,targetUid,personId,invitationId,action:"demo_staff_identity_staged",reason,revision,...(atomic?{completionMode:"atomic_v1",priorReview:Boolean(i.data().demoAdmissionReview),priorReservation:designation.exists}:{}),createdAt:now});
          return;
        }
        tx.update(inviteRef,{revision,demoAdmissionReview:{status:"prepared_only",uid:targetUid,personId,role:i.data().requestedRole,
          invitationRevision:revision,personRevision:input.expectedPersonRevision,schoolRevision:input.expectedSchoolRevision,reviewedByUid:uid,reviewedAt:now},
          updatedAt:now,updatedByUid:uid});
        tx.create(auditRef,{schoolId,actorUid:uid,targetUid,personId,invitationId,action:"demo_staff_candidate_reviewed",reason,revision,createdAt:now});
      });
      return {schoolId,invitationId,revision:reserving?input.expectedInvitationRevision:revision,status:staging?"staged":reserving?"reserved_only":"prepared_only",accessEnabled:false};
      }catch(error){
        const blocked=demoStaffBlockedReceipt(error,input,{schoolId,invitationId,action});
        if(blocked)return blocked;
        throw error;
      }
    }
    if(action==="set_demo_admission_check"){
      const expectedSchoolRevision=input.expectedSchoolRevision,expectedCheckRevision=input.expectedCheckRevision,
        opening=input.mode==="open",revoking=input.mode==="revoke",reason=phrase(input.reason,12,500,"Verification window reason");
      if(!["open","pause","revoke"].includes(input.mode)||!Number.isSafeInteger(expectedSchoolRevision)||expectedSchoolRevision<1||
         !Number.isSafeInteger(expectedCheckRevision)||expectedCheckRevision<0)
        fail("invalid-argument","Review the exact school and verification window revision.");
      let targets=[],accounts=[],duration=15,targetUid=null,persistent=false;
      if(opening){
        // Single-target callers from the previous frontend are still supported.
        if(input.targetUids!==undefined&&input.targetUid)fail("invalid-argument","Choose one exact account selection.");
        targets=input.targetUids===undefined?[input.targetUid]:input.targetUids;
        duration=input.durationMinutes===undefined?15:input.durationMinutes;
        persistent=input.persistent===true;
        if(input.allowDemoClassroom===true&&input.allowOwnClasses!==true)
          fail("invalid-argument","Classroom testing requires explicit own-class access.");
        if(persistent&&(duration!==0||input.confirmPersistent!==true||input.allowOwnClasses!==true))
          fail("invalid-argument","Explicitly confirm persistent restricted class access.");
        if(!Array.isArray(targets)||targets.length<1||targets.length>DEMO_WINDOW_MAX_ACCOUNTS||
           targets.some(value=>typeof value!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(value))||
           new Set(targets).size!==targets.length||(!persistent&&!DEMO_WINDOW_MINUTES.includes(duration))||input.confirmSyntheticOnly!==true)
          fail("invalid-argument","Select 1–24 distinct staged synthetic logins and a supported verification duration.");
        try{accounts=await Promise.all(targets.map(target=>auth.getUser(target)));}catch{fail("failed-precondition","One or more selected logins could not be verified. No window opened.");}
        if(accounts.some((account,i)=>account?.uid!==targets[i]||account.disabled!==false||account.emailVerified!==true||!account.email))
          fail("failed-precondition","All selected accounts must have enabled verified logins. No window opened.");
      }else if(revoking){
        targetUid=input.targetUid;
        if(typeof targetUid!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid))
          fail("invalid-argument","Select the exact account to remove from this window.");
      }
      return db.runTransaction(async tx=>{
        const read=ref=>tx.get(ref);
        const [snap,actor,actorDesignation]=await Promise.all([read(schoolRef),read(db.doc("platform_admins/"+uid)),read(db.doc("platform_test_accounts/"+uid))]);
        if(!actor.exists||actor.data()?.status!=="active"||actor.data()?.role!=="platform_admin"||actorDesignation.data()?.kind==="demo")
          fail("permission-denied","An explicit active System Administrator grant is required.");
        const school=snap.data(),previous=school?.demoAdmissionCheck;
        assertDemoDesignation(school);
        if(!snap.exists||!isDemoTenant(school)||school.revision!==expectedSchoolRevision||
           (previous?.revision??0)!==expectedCheckRevision||
           (previous&&(!Number.isSafeInteger(previous.revision)||!["open","paused"].includes(previous.status))))
          fail("failed-precondition","Verification window or school changed. Reload the review.");
        const now=Date.now(),revision=expectedCheckRevision+1;
        let gate,affected=[];
        if(opening){
          if(demoWindowIsOpen(previous,now))
            fail("failed-precondition","Pause the current verification window before opening another.");
          // All bindings are revalidated in the same transaction; a single
          // inconsistent identity prevents the entire group from opening.
          const bindings=await Promise.all(accounts.map((account,i)=>readStagedDemoBinding({db,read,schoolId,school,uid:targets[i],email:account.email})));
          if(new Set(bindings.map(row=>row.personId)).size!==bindings.length)
            fail("failed-precondition","Duplicate school person bindings require individual review.");
          if(input.allowOwnClasses===true&&bindings.some(row=>!["teacher","student"].includes(row.role)))
            fail("failed-precondition","Class preview requires staged teachers or students only.");
          gate={bindings,status:"open",revision,schoolRevision:school.revision,durationMinutes:duration,persistent,expiresAt:persistent?0:Date.now()+duration*60000,allowOwnClasses:input.allowOwnClasses===true,allowDemoClassroom:input.allowDemoClassroom===true};
          affected=targets;
        }else{
          if(previous?.status!=="open")fail("failed-precondition","No open verification window to change.");
          const bindings=demoWindowBindings(previous).map(({uid,personId,role,reservationRevision,membershipRevision,indexRevision,personRevision})=>
            ({uid,personId,role,reservationRevision,membershipRevision,indexRevision,personRevision}));
          duration=demoWindowDuration(previous);persistent=previous.persistent===true;
          if(revoking){
            if(!demoWindowIsOpen(previous,now)||previous.schoolRevision!==school.revision||!bindings.some(row=>row.uid===targetUid))
              fail("failed-precondition","The selected account or window changed. Reload the review.");
            const remaining=bindings.filter(row=>row.uid!==targetUid);
            gate={bindings:remaining,status:remaining.length?"open":"paused",revision,schoolRevision:school.revision,durationMinutes:remaining.length?duration:15,
              persistent:remaining.length>0&&persistent,expiresAt:remaining.length?previous.expiresAt:0,allowOwnClasses:remaining.length>0&&previous.allowOwnClasses===true,allowDemoClassroom:remaining.length>0&&previous.allowDemoClassroom===true};
            affected=[targetUid];
          }else{
            gate={bindings:[],status:"paused",revision,schoolRevision:school.revision,durationMinutes:15,persistent:false,expiresAt:0,allowOwnClasses:false,allowDemoClassroom:false};
            affected=bindings.map(row=>row.uid);
          }
        }
        const at=FieldValue.serverTimestamp();
        tx.update(schoolRef,{demoAdmissionCheck:{...gate,changedAt:at,changedByUid:uid}});
        tx.create(auditRef,{schoolId,actorUid:uid,...(affected.length===1?{targetUid:affected[0]}:{}),targetUids:affected,
          action:opening?"demo_admission_check_opened":revoking?"demo_admission_check_account_revoked":"demo_admission_check_paused",
          reason,revision,durationMinutes:duration,persistent,allowOwnClasses:gate.allowOwnClasses===true,allowDemoClassroom:gate.allowDemoClassroom===true,createdAt:at});
        return {schoolId,schoolRevision:school.revision,checkRevision:revision,status:gate.status,expiresAt:gate.expiresAt,
          accountCount:gate.bindings.length,durationMinutes:gate.durationMinutes,persistent:gate.persistent===true,allowOwnClasses:gate.allowOwnClasses===true,allowDemoClassroom:gate.allowDemoClassroom===true,accessEnabled:false};
      });
    }
    if(action==="get_demo_onboarding_review"){
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      const data=school.data();
      const result=await demoOnboardingReview({db,auth,schoolId,schoolData:data});
      const setup=result.coverage==="bounded"?await standardSetupStatus({db,schoolId,schoolData:data}):null;
      const current=await schoolRef.get();
      if(!current.exists||current.data().revision!==data.revision||!isDemoTenant(current.data()))
        fail("failed-precondition","School selection changed. Refresh the review.");
      assertDemoDesignation(current.data());
      const gate=current.data().demoAdmissionCheck;
      return {...result,schoolRevision:data.revision,setupChecks:setup?.checks||null,
        admissionCheck:{status:demoWindowIsOpen(gate)?"open":gate?.status==="open"?"expired":"paused",
          revision:gate?.revision??0,expiresAt:gate?.expiresAt??0,persistent:gate?.persistent===true,allowOwnClasses:gate?.allowOwnClasses===true,allowDemoClassroom:gate?.allowDemoClassroom===true,
          durationMinutes:demoWindowDuration(gate),accounts:demoWindowIsOpen(gate)?demoWindowBindings(gate).map(({uid,role})=>({uid,role})):[]}};
    }
    if(action==="get_setup_status"){
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      return await standardSetupStatus({db,schoolId,schoolData:school.data()});
    }
    if(action==="activate_standard"){
      const reason=phrase(input.reason,12,500,"Activation reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before activating it.");
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      const data=school.data();
      assertNonDemoActivation(data);
      if(data.revision!==expectedRevision)
        fail("failed-precondition","The school changed after you reviewed setup. Refresh before activating.");
      const mode=data.provisioningMode||
        ((data.compatibilityMode||"legacy_allowed")==="v4_only"?"standard":"legacy_migration");
      if(mode!=="standard"||(data.compatibilityMode||"legacy_allowed")!=="v4_only")
        fail("failed-precondition","Use the legacy pilot/cutover workflow for this institution.");
      if(data.state!=="draft")
        fail("failed-precondition","Only a draft standard school can be activated from setup.");
      const setup=await standardSetupStatus({db,schoolId,schoolData:data});
      if(!setup.ready)
        fail("failed-precondition","Complete the standard school setup checklist before activation.");
      await db.runTransaction(async tx=>{
        const current=await tx.get(schoolRef);
        if(!current.exists||current.data().state!=="draft")
          fail("failed-precondition","The school state changed. Refresh before activating.");
        assertNonDemoActivation(current.data());
        if(current.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after setup review. Refresh before activating.");
        const now=FieldValue.serverTimestamp();
        tx.update(schoolRef,{state:"active",productionAuthorized:true,
          revision:(current.data().revision||0)+1,activatedByUid:uid,activatedAt:now,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"standard_school_activated",
          reason,createdAt:now});
      });
      return {schoolId,state:"active",productionAuthorized:true};
    }
    if(action==="get_cutover_decisions"){
      const [school,decision]=await Promise.all([schoolRef.get(),cutoverDecisionRef.get()]);
      if(!school.exists)fail("not-found","The school does not exist.");
      const firstAdminUid=school.data().firstAdminUid||null;
      let firstAdminActive=false;
      if(firstAdminUid){
        const member=await db.doc("schools/"+schoolId+"/memberships/"+firstAdminUid).get();
        firstAdminActive=member.exists&&member.data().schoolId===schoolId&&
          member.data().status==="active"&&Array.isArray(member.data().roles)&&
          member.data().roles.includes("school_admin");
      }
      return {schoolId,firstAdminUid,firstAdminActive,
        decisions:decision.exists?decision.data():null};
    }
    if(action==="get_mcs_cutover_package"){
      if(schoolId!=="mcs-manila")return {schoolId,required:false,recorded:false};
      const record=await db.doc("platform_schools/"+schoolId+"/private_config/mcs_cutover_package").get();
      const data=record.exists?record.data():null,recordedAt=data?.recordedAt?.toMillis?.()||0;
      return {schoolId,required:true,recorded:record.exists,
        ready:Boolean(data?.readyForCompatibilitySwitch),
        packageSha256:data?.packageSha256||null,artifactSetSha256:data?.artifactSetSha256||null,
        packageGeneratedAt:data?.packageGeneratedAt||null,recordedAt:recordedAt||null,
        fresh:Boolean(recordedAt&&Date.now()-recordedAt>=0&&Date.now()-recordedAt<=MCS_CUTOVER_PACKAGE_MAX_AGE_MS)};
    }
    if(action==="record_mcs_cutover_package"){
      if(schoolId!=="mcs-manila")
        fail("invalid-argument","The protected cutover-package gate currently applies only to the confirmed MCS pilot.");
      const checked=validateMcsCutoverPackage(input.package),reason=phrase(input.reason,12,500,"Package review reason"),
        readiness=await evaluateSchoolCutoverReadiness({db,schoolId}),
        packageRef=db.doc("platform_schools/"+schoolId+"/private_config/mcs_cutover_package");
      if(!readiness.ready||readiness.compatibilityMode!=="legacy_allowed")
        fail("failed-precondition","Live MCS readiness changed. Regenerate the cutover package before recording it.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||school.data().state!=="active"||
           (school.data().compatibilityMode||"legacy_allowed")!=="legacy_allowed")
          fail("failed-precondition","MCS must be active and legacy-compatible while the cutover package is recorded.");
        const now=FieldValue.serverTimestamp();
        tx.set(packageRef,{
          schema:MCS_CUTOVER_PACKAGE_SCHEMA,schoolId,readyForCompatibilitySwitch:true,
          packageSha256:checked.packageSha256,artifactSetSha256:checked.artifactSetSha256,
          packageGeneratedAt:checked.generatedAt,artifactSchemas:checked.artifactSchemas,
          artifactSha256:checked.artifactSha256,recordedByUid:uid,recordedAt:now
        },{merge:false});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"mcs_cutover_package_recorded",
          packageSha256:checked.packageSha256,artifactSetSha256:checked.artifactSetSha256,
          reason,createdAt:now});
      });
      return {schoolId,recorded:true,packageSha256:checked.packageSha256,
        artifactSetSha256:checked.artifactSetSha256};
    }
    if(action==="save_cutover_decisions"){
      let decisions;
      try{decisions=normalizeCutoverDecisions(input.decisions||{});}
      catch(error){fail("invalid-argument",error.message);}
      const reason=phrase(input.reason,12,500,"Decision review reason");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||!["draft","pilot","active","suspended"].includes(school.data().state))
          fail("failed-precondition","The school must exist and must not be archived.");
        const firstAdminUid=school.data().firstAdminUid;
        if(!firstAdminUid)fail("failed-precondition","Designate the first verified school administrator first.");
        const admin=await tx.get(db.doc("schools/"+schoolId+"/memberships/"+firstAdminUid));
        if(!admin.exists||admin.data().schoolId!==schoolId||admin.data().status!=="active"||
           !Array.isArray(admin.data().roles)||!admin.data().roles.includes("school_admin"))
          fail("failed-precondition","The first school administrator grant is not active.");
        if(decisions.dataStewardRole!=="school_admin"){
          const stewardRole=governanceRoleId(decisions.dataStewardRole),
            assignment=await tx.get(db.doc("platform_schools/"+schoolId+"/governance_roles/"+stewardRole));
          if(!assignment.exists||assignment.data().status!=="active")
            fail("failed-precondition","Assign the selected data-steward governance role to this school first.");
          decisions.dataStewardRole=stewardRole;
        }
        const current=await tx.get(cutoverDecisionRef),now=FieldValue.serverTimestamp(),
          revision=(current.data()?.revision||0)+1;
        tx.set(cutoverDecisionRef,{schema:CUTOVER_DECISION_SCHEMA,schoolId,firstAdminUid,
          ...decisions,revision,reviewedByUid:uid,reviewedAt:now,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_cutover_decisions_saved",
          firstAdminUid,retentionMode:decisions.retentionMode,dataStewardRole:decisions.dataStewardRole,
          aiPermission:decisions.aiPermission,repositoryPermission:decisions.repositoryPermission,
          revision,reason,createdAt:now});
      });
      return {schoolId,saved:true};
    }
    if(action==="create_draft") {
      const displayName=phrase(input.displayName,3,120,"Institution name");
      await db.runTransaction(async tx=>{
        if((await tx.get(schoolRef)).exists)fail("already-exists","The school already exists.");
        tx.create(schoolRef,{
          displayName,state:"draft",revision:1,compatibilityMode:"v4_only",provisioningMode:"standard",productionAuthorized:false,
          dataLocation:{type:"shared_firestore_namespace",database:"(default)",path:"schools/"+schoolId},
          firstAdminUid:null,aiEnabled:false,storageEnabled:false,
          readiness:{},createdByUid:uid,createdAt:FieldValue.serverTimestamp(),
          updatedAt:FieldValue.serverTimestamp()
        });
        tx.create(auditRef,{actorUid:uid,action:"school_draft_created",schoolId,createdAt:FieldValue.serverTimestamp()});
      });
      return {schoolId,state:"draft"};
    }
    if(action==="designate_demo"){
      const reason=phrase(input.reason,12,500,"Demo designation reason"),
        expectedRevision=Number(input.expectedRevision);
      if(input.confirmSyntheticOnly!==true||input.confirmSchoolId!==schoolId)
        fail("invalid-argument","Confirm the exact tenant ID and synthetic-only use.");
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before designating it.");
      let result;
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists)fail("not-found","The school does not exist.");
        const data=school.data();
        if(data.revision!==expectedRevision)fail("failed-precondition","The school changed. Refresh before designating it.");
        assertDemoDesignation(data);
        if(isDemoTenant(data)){result={schoolId,state:"draft",tenantPurpose:"demo",revision:expectedRevision};return;}
        const now=FieldValue.serverTimestamp(),revision=expectedRevision+1;
        tx.update(schoolRef,{tenantPurpose:"demo",productionAuthorized:false,revision,
          demoDesignatedAt:now,demoDesignatedByUid:uid,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_demo_designated",reason,createdAt:now});
        result={schoolId,state:"draft",tenantPurpose:"demo",revision};
      });
      return result;
    }
    if(action==="update_registry"){
      const displayName=phrase(input.displayName,3,120,"Registry display name"),
        reason=phrase(input.reason,12,500,"Registry update reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before updating its registry entry.");
      let result;
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists)fail("not-found","The school does not exist.");
        const data=school.data(),revision=Number(data.revision)||1;
        if(revision!==expectedRevision)
          fail("failed-precondition","The school changed after you opened it. Refresh before saving.");
        if(data.state==="archived")
          fail("failed-precondition","Restore this school before editing its platform registry label.");
        const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
        tx.update(schoolRef,{displayName,revision:nextRevision,updatedByUid:uid,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_registry_updated",
          previousDisplayName:String(data.displayName||"").slice(0,120),displayName,reason,createdAt:now});
        result={schoolId,displayName,state:data.state,revision:nextRevision};
      });
      return result;
    }
    if(action==="archive_school"){
      const reason=phrase(input.reason,12,500,"School retirement reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before retiring it.");
      let result;
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists)fail("not-found","The school does not exist.");
        const data=school.data(),revision=Number(data.revision)||1;
        if(revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before retiring it.");
        if(!["draft","suspended"].includes(data.state))
          fail("failed-precondition","Only a draft or suspended school can be retired. End pilot activity or suspend an active school first.");
        const now=FieldValue.serverTimestamp(),nextRevision=revision+1;
        tx.update(schoolRef,{state:"archived",archivedFromState:data.state,archiveReason:reason,
          archivedByUid:uid,archivedAt:now,revision:nextRevision,updatedByUid:uid,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_archived",
          beforeState:data.state,afterState:"archived",reason,createdAt:now});
        result={schoolId,state:"archived",revision:nextRevision};
      });
      return result;
    }
    if(action==="restore_archived_school"){
      const reason=phrase(input.reason,12,500,"School restore reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the archived school before restoring it.");
      let result;
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists)fail("not-found","The school does not exist.");
        const data=school.data(),revision=Number(data.revision)||1;
        if(revision!==expectedRevision)
          fail("failed-precondition","The archived school changed after you reviewed it. Refresh before restoring.");
        if(data.state!=="archived")
          fail("failed-precondition","Only an archived school can be restored by this action.");
        const restoredState=["draft","suspended"].includes(data.archivedFromState)?data.archivedFromState:"draft",
          now=FieldValue.serverTimestamp(),nextRevision=revision+1;
        tx.update(schoolRef,{state:restoredState,restoreReason:reason,restoredByUid:uid,restoredAt:now,
          revision:nextRevision,updatedByUid:uid,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_archived_restored",
          beforeState:"archived",afterState:restoredState,reason,createdAt:now});
        result={schoolId,state:restoredState,revision:nextRevision};
      });
      return result;
    }
    if(action==="list_school_admins"){
      const [school,snap]=await Promise.all([
        schoolRef.get(),
        db.collection("schools/"+schoolId+"/memberships")
          .where("roles","array-contains","school_admin").limit(101).get()
      ]);
      if(!school.exists)fail("not-found","The school does not exist.");
      if(snap.size===101)fail("resource-exhausted","School Administrator list requires pagination.");
      const rows=snap.docs.filter(doc=>{
        const row=doc.data();
        return row.schoolId===schoolId&&Array.isArray(row.roles)&&row.roles.includes("school_admin");
      });
      let resolved={users:[],notFound:[]};
      if(rows.length){
        try{resolved=await auth.getUsers(rows.map(doc=>({uid:doc.id})));}
        catch(error){
          console.warn("School Administrator identity resolution failed",{schoolId,code:error?.code||"unknown"});
        }
      }
      const users=new Map((resolved.users||[]).map(user=>[user.uid,user]));
      const activeCount=rows.filter(doc=>doc.data().status==="active").length;
      const firstAdminUid=String(school.data().firstAdminUid||"");
      return {
        schoolId,activeCount,
        admins:rows.map(doc=>{
          const row=doc.data(),user=users.get(doc.id);
          return {
            uid:doc.id,
            displayName:String(row.displayName||user?.displayName||"School Administrator").slice(0,140),
            email:user?.email||"",
            emailVerified:user?.emailVerified===true,
            accountDisabled:user?.disabled===true,
            status:String(row.status||"unknown").slice(0,40),
            roles:Array.isArray(row.roles)?row.roles.slice(0,20):[],
            revision:Number(row.revision)||1,
            isFirstAdmin:doc.id===firstAdminUid
          };
        }).sort((a,b)=>(a.status==="active"?0:1)-(b.status==="active"?0:1)||
          a.displayName.localeCompare(b.displayName)||a.uid.localeCompare(b.uid))
      };
    }
    if(action==="grant_school_admin") {
      const targetUid=phrase(input.targetUid,8,128,"Verified administrator UID");
      const reason=phrase(input.reason,12,500,"Reason");
      const target=await auth.getUser(targetUid);
      if(!target.emailVerified || target.disabled)
        fail("failed-precondition","The target account is not a verified active identity.");
      const memberRef=db.doc("schools/"+schoolId+"/memberships/"+targetUid);
      const indexRef=db.doc("platform_users/"+targetUid+"/memberships/"+schoolId);
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef),member=await tx.get(memberRef);
        await assertOrdinarySchoolIdentity({db,uid:targetUid,read:ref=>tx.get(ref)});
        if(!school.exists||!["draft","pilot","active","suspended"].includes(school.data().state))
          fail("failed-precondition","The school must exist and must not be archived.");
        if(member.exists && member.data().status==="suspended")
          fail("failed-precondition","Use reviewed membership recovery for a suspended account.");
        const previous=member.exists?member.data():null;
        const roles=addSchoolAdminRole(previous?.roles);
        const revision=(previous?.revision||0)+1;
        const grant={schoolId,status:"active",roles,revision,
          updatedAt:FieldValue.serverTimestamp(),updatedByUid:uid};
        tx.set(memberRef,grant,{merge:true});
        tx.set(indexRef,{schoolId,status:"active",roles,revision,
          updatedAt:FieldValue.serverTimestamp()});
        if(!school.data().firstAdminUid)tx.update(schoolRef,{firstAdminUid:targetUid});
        tx.create(auditRef,{schoolId,actorUid:uid,targetUid,action:"school_admin_granted",
          reason,createdAt:FieldValue.serverTimestamp()});
      });
      return {schoolId,adminUid:targetUid,status:"active"};
    }
    if(action==="suspend_school_admin"||action==="restore_school_admin") {
      const targetUid=phrase(input.targetUid,8,128,"School administrator UID");
      const expectedMembershipRevision=Number(input.expectedMembershipRevision);
      if(!Number.isSafeInteger(expectedMembershipRevision)||expectedMembershipRevision<1)
        fail("invalid-argument","Refresh the School Administrator list before changing access.");
      const reason=phrase(input.reason,12,500,action==="restore_school_admin"?"Recovery reason":"Suspension reason");
      const memberRef=db.doc("schools/"+schoolId+"/memberships/"+targetUid);
      const indexRef=db.doc("platform_users/"+targetUid+"/memberships/"+schoolId);
      const restoring=action==="restore_school_admin";
      if(restoring){
        let target;
        try{target=await auth.getUser(targetUid);}
        catch(error){
          if(error?.code==="auth/user-not-found")
            fail("failed-precondition","The Firebase account no longer exists. Recreate or relink the identity before restoring school access.");
          throw error;
        }
        if(!target.emailVerified||target.disabled)
          fail("failed-precondition","Restore the Firebase account to a verified active identity before restoring school access.");
      }
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef),member=await tx.get(memberRef);
        if(!school.exists||!["draft","pilot","active","suspended"].includes(school.data().state))
          fail("failed-precondition","The school must exist and must not be archived.");
        if(!member.exists||member.data().schoolId!==schoolId||
           !Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin"))
          fail("failed-precondition","The target is not a school administrator for this institution.");
        if((Number(member.data().revision)||1)!==expectedMembershipRevision)
          fail("failed-precondition","This School Administrator access record changed after you reviewed it. Refresh the administrator list before retrying.");
        if(restoring){
          await assertOrdinarySchoolIdentity({db,uid:targetUid,read:ref=>tx.get(ref)});
          if(member.data().status!=="suspended")
            fail("failed-precondition","Only a suspended school administrator can be recovered.");
        }else{
          if(member.data().status!=="active")
            fail("failed-precondition","Only an active school administrator can be suspended.");
          const admins=await tx.get(db.collection("schools/"+schoolId+"/memberships")
            .where("roles","array-contains","school_admin").limit(50));
          const otherActive=admins.docs.some(doc=>doc.id!==targetUid&&doc.data().schoolId===schoolId&&
            doc.data().status==="active");
          if(!otherActive)
            fail("failed-precondition","Designate another active school administrator before suspending the last administrator.");
        }
        const now=FieldValue.serverTimestamp(),roles=member.data().roles,
          revision=(member.data().revision||0)+1,status=restoring?"active":"suspended";
        tx.update(memberRef,{status,revision,updatedAt:now,updatedByUid:uid,
          ...(restoring?{restoredAt:now,restoredByUid:uid,restoreReason:reason}:
            {suspendedAt:now,suspendedByUid:uid,suspensionReason:reason})});
        tx.set(indexRef,{schoolId,status,roles,revision,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,targetUid,
          action:restoring?"school_admin_recovered":"school_admin_suspended",
          reason,createdAt:now});
      });
      return {schoolId,adminUid:targetUid,status:restoring?"active":"suspended"};
    }
    if(action==="start_pilot") {
      const scopeReference=phrase(input.scopeReference,8,240,"Pilot scope reference"),
        reason=phrase(input.reason,12,500,"Pilot reason"),ack=input.acknowledgements||{},
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before starting a pilot.");
      for(const key of ["limitedScopeReviewed","legacyCompatibilityRequired","productionNotAuthorized"])
        if(ack[key]!==true)fail("failed-precondition","Confirm the limited scope, legacy compatibility and non-production pilot status.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||school.data().state!=="draft")
          fail("failed-precondition","Only a draft school can enter controlled pilot mode.");
        assertNonDemoActivation(school.data());
        if(school.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before starting the pilot.");
        const adminUid=school.data().firstAdminUid;
        if(!adminUid)fail("failed-precondition","Designate the first verified school administrator before pilot access.");
        const member=await tx.get(db.doc("schools/"+schoolId+"/memberships/"+adminUid));
        if(!member.exists||member.data().schoolId!==schoolId||member.data().status!=="active"||
           !Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin"))
          fail("failed-precondition","The designated pilot administrator is not active.");
        const now=FieldValue.serverTimestamp();
        tx.update(schoolRef,{state:"pilot",compatibilityMode:"legacy_allowed",productionAuthorized:false,
          pilot:{status:"active",scopeReference,productionAuthorized:false,
            institutionalApprovalStatus:"pending",startedByUid:uid,startedAt:now},
          revision:(school.data().revision||0)+1,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_controlled_pilot_started",
          scopeReference,reason,createdAt:now});
      });
      return {schoolId,state:"pilot",compatibilityMode:"legacy_allowed",productionAuthorized:false};
    }
    if(action==="end_pilot") {
      const reason=phrase(input.reason,12,500,"Pilot close reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before ending the pilot.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||school.data().state!=="pilot")
          fail("failed-precondition","Only a controlled pilot can be returned to draft.");
        if(school.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before ending the pilot.");
        const now=FieldValue.serverTimestamp(),pilot=school.data().pilot||{};
        tx.update(schoolRef,{state:"draft",compatibilityMode:"legacy_allowed",productionAuthorized:false,
          pilot:{...pilot,status:"ended",productionAuthorized:false,endedByUid:uid,endedAt:now},
          revision:(school.data().revision||0)+1,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_controlled_pilot_ended",
          reason,createdAt:now});
      });
      return {schoolId,state:"draft",compatibilityMode:"legacy_allowed",productionAuthorized:false};
    }

    if(action==="activate") {
      const attestation=input.attestation||{};
      if(requiredAttestations.some(key=>attestation[key]!==true))
        fail("failed-precondition","Institutional authority, provenance, calendar and privacy approval must be confirmed.");
      const reason=phrase(input.reason,12,500,"Activation reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before activation.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||!["draft","pilot"].includes(school.data().state))
          fail("failed-precondition","Only a draft or controlled-pilot institution can be activated.");
        assertNonDemoActivation(school.data());
        if(school.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before activation.");
        const adminUid=school.data().firstAdminUid;
        if(!adminUid)fail("failed-precondition","Designate the first verified school administrator.");
        const member=await tx.get(db.doc("schools/"+schoolId+"/memberships/"+adminUid));
        if(!member.exists||member.data().status!=="active"||
           !Array.isArray(member.data().roles)||!member.data().roles.includes("school_admin"))
          fail("failed-precondition","The first administrator's grant is not active.");
        const now=FieldValue.serverTimestamp(),pilot=school.data().pilot||null;
        tx.update(schoolRef,{state:"active",readiness:attestation,productionAuthorized:true,
          ...(pilot?{pilot:{...pilot,status:"promoted",productionAuthorized:true,
            promotedByUid:uid,promotedAt:now}}:{}),
          revision:(school.data().revision||0)+1,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_activated",reason,
          attestationKeys:requiredAttestations,createdAt:FieldValue.serverTimestamp()});
      });
      return {schoolId,state:"active"};
    }

    if(action==="set_compatibility_mode"){
      const mode=input.mode;
      if(!["legacy_allowed","v4_only"].includes(mode))
        fail("invalid-argument","Choose a supported school compatibility mode.");
      const reason=phrase(input.reason,12,500,"Compatibility-mode reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before changing compatibility mode.");
      let requiredMcsPackage=null;
      if(mode==="v4_only"){
        const readiness=await evaluateSchoolCutoverReadiness({db,schoolId});
        if(!readiness.ready)
          fail("failed-precondition","Resolve the school cutover readiness blockers before retiring legacy compatibility.");
        if(schoolId==="mcs-manila"){
          const packageRef=db.doc("platform_schools/"+schoolId+"/private_config/mcs_cutover_package"),
            packageDoc=await packageRef.get(),data=packageDoc.exists?packageDoc.data():null,
            recordedAt=data?.recordedAt?.toMillis?.()||0;
          if(!data||data.schema!==MCS_CUTOVER_PACKAGE_SCHEMA||data.readyForCompatibilitySwitch!==true||
             !/^[a-f0-9]{64}$/.test(String(data.packageSha256||""))||
             !recordedAt||Date.now()-recordedAt<0||Date.now()-recordedAt>MCS_CUTOVER_PACKAGE_MAX_AGE_MS)
            fail("failed-precondition","Generate, review and record a fresh successful MCS cutover package before V4-only activation.");
          requiredMcsPackage={ref:packageRef,packageSha256:data.packageSha256,
            artifactSetSha256:data.artifactSetSha256,recordedAt};
        }
        const attestation=input.attestation||{};
        for(const key of ["continuityBackupCaptured","migrationReconciled","rollbackReviewed","v4RoutesValidated"])
          if(attestation[key]!==true)
            fail("failed-precondition","Continuity backup, migration reconciliation, rollback and V4 route validation must all be confirmed.");
      }
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||!["active","suspended"].includes(school.data().state))
          fail("failed-precondition","Compatibility mode can be changed only for an active or suspended school.");
        if(school.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before changing compatibility mode.");
        if(mode==="v4_only"&&requiredMcsPackage){
          const packageDoc=await tx.get(requiredMcsPackage.ref),data=packageDoc.exists?packageDoc.data():null,
            recordedAt=data?.recordedAt?.toMillis?.()||0;
          if(!data||data.packageSha256!==requiredMcsPackage.packageSha256||
             data.artifactSetSha256!==requiredMcsPackage.artifactSetSha256||
             data.readyForCompatibilitySwitch!==true||Date.now()-recordedAt<0||
             Date.now()-recordedAt>MCS_CUTOVER_PACKAGE_MAX_AGE_MS)
            fail("failed-precondition","The recorded MCS cutover package changed or expired. Regenerate it before cutover.");
        }
        assertNonDemoActivation(school.data());
        const before=school.data().compatibilityMode||"legacy_allowed";
        if(before===mode)return;
        const now=FieldValue.serverTimestamp();
        tx.update(schoolRef,{
          compatibilityMode:mode,revision:(school.data().revision||0)+1,updatedAt:now,
          ...(mode==="v4_only"?{
            cutoverAt:now,cutoverByUid:uid,cutoverReason:reason,
            ...(requiredMcsPackage?{
              cutoverPackageSha256:requiredMcsPackage.packageSha256,
              cutoverArtifactSetSha256:requiredMcsPackage.artifactSetSha256
            }:{}),
            cutoverAttestations:{
              continuityBackupCaptured:true,migrationReconciled:true,
              rollbackReviewed:true,v4RoutesValidated:true
            }
          }:{
            compatibilityRollbackAt:now,compatibilityRollbackByUid:uid,
            compatibilityRollbackReason:reason
          })
        });
        tx.create(auditRef,{schoolId,actorUid:uid,
          action:mode==="v4_only"?"school_v4_cutover_enabled":"school_legacy_compatibility_restored",
          beforeCompatibilityMode:before,afterCompatibilityMode:mode,reason,
          ...(mode==="v4_only"&&requiredMcsPackage?{
            cutoverPackageSha256:requiredMcsPackage.packageSha256,
            cutoverArtifactSetSha256:requiredMcsPackage.artifactSetSha256
          }:{}),createdAt:now});
      });
      return {schoolId,compatibilityMode:mode};
    }

    if(action==="get_recovery_status"){
      const school=await schoolRef.get();
      if(!school.exists)fail("not-found","The school does not exist.");
      const admins=await db.collection("schools/"+schoolId+"/memberships")
        .where("roles","array-contains","school_admin").limit(101).get();
      if(admins.size===101)
        fail("resource-exhausted","School administrator recovery review requires pagination.");
      const activeAdmins=admins.docs.filter(doc=>{
        const row=doc.data();
        return row.schoolId===schoolId&&row.status==="active"&&
          Array.isArray(row.roles)&&row.roles.includes("school_admin");
      });
      const suspendedAdmins=admins.docs.filter(doc=>{
        const row=doc.data();
        return row.schoolId===schoolId&&row.status==="suspended"&&
          Array.isArray(row.roles)&&row.roles.includes("school_admin");
      });
      const data=school.data(),blockers=[];
      if(data.state!=="suspended")blockers.push("The institution is not currently suspended.");
      if(data.productionAuthorized!==true)blockers.push("The institution has no prior production authorization to restore.");
      if(!activeAdmins.length)blockers.push("Restore or designate an active School Administrator before restoring the institution.");
      return {
        schoolId,state:data.state,revision:Number(data.revision)||1,
        productionAuthorized:data.productionAuthorized===true,
        activeAdminCount:activeAdmins.length,suspendedAdminCount:suspendedAdmins.length,
        canResume:blockers.length===0,blockers
      };
    }

    if(action==="resume") {
      const reason=phrase(input.reason,12,500,"School recovery reason");
      if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1)
        fail("invalid-argument","Refresh the school before restoring access.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||school.data().state!=="suspended")
          fail("failed-precondition","Only a suspended school can be restored.");
        assertNonDemoActivation(school.data());
        if(school.data().revision!==input.expectedRevision)
          fail("failed-precondition","The school changed. Refresh before restoring access.");
        if(school.data().productionAuthorized!==true)
          fail("failed-precondition","Restore access only for a previously authorized institution.");
        const admins=await tx.get(db.collection("schools/"+schoolId+"/memberships")
          .where("roles","array-contains","school_admin"));
        if(!admins.docs.some(doc=>doc.data().schoolId===schoolId&&doc.data().status==="active"))
          fail("failed-precondition","Restore or designate an active school administrator before restoring the school.");
        const now=FieldValue.serverTimestamp();
        tx.update(schoolRef,{state:"active",revision:school.data().revision+1,
          resumedByUid:uid,resumedAt:now,updatedAt:now});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_resumed",reason,
          beforeState:"suspended",afterState:"active",createdAt:now});
      });
      return {schoolId,state:"active"};
    }
    if(action==="suspend") {
      const reason=phrase(input.reason,12,500,"Suspension reason"),
        expectedRevision=Number(input.expectedRevision);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
        fail("invalid-argument","Refresh the school before suspension.");
      await db.runTransaction(async tx=>{
        const school=await tx.get(schoolRef);
        if(!school.exists||school.data().state!=="active")
          fail("failed-precondition","Only an active school may be suspended.");
        if(school.data().revision!==expectedRevision)
          fail("failed-precondition","The school changed after you reviewed it. Refresh before suspension.");
        tx.update(schoolRef,{state:"suspended",revision:(school.data().revision||0)+1,
          updatedAt:FieldValue.serverTimestamp()});
        tx.create(auditRef,{schoolId,actorUid:uid,action:"school_suspended",reason,
          createdAt:FieldValue.serverTimestamp()});
      });
      return {schoolId,state:"suspended"};
    }
    fail("invalid-argument","Unknown platform school operation.");
  };
}
module.exports={demoStaffBlockedReceipt,demoIdentityConflictReason,demoStaffLoginReadiness,explicitDemoStaffGrant,assertCurrentDemoStaffReview,stagedDemoStaffMembership,addSchoolAdminRole,createPlatformSchoolService,ownerContext,standardSetupStatus,isDemoTenant,assertDemoDesignation,assertNonDemoActivation,demoOnboardingReview,assertDemoStaffCandidate,assertDemoCandidateIdentity,listDemoStaffCandidates,assertDemoStudentPreparation,listDemoStudentPreparation,demoIdentityHasConflicts,currentDemoStaffReview,assertDemoStaffReservationReview,matchingDemoReservation};
