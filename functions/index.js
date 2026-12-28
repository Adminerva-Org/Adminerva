/** Cloud Functions v2 notifications and opt-in monitoring maintenance. Production main pushes deploy the Firebase backend through GitHub Actions. */
// Firebase Cloud Functions v2. Requires separate Firebase deployment.
const {initializeApp,getApp}=require("firebase-admin/app");
const {getFirestore,FieldValue,Timestamp}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const {getMessaging}=require("firebase-admin/messaging");
const {getStorage}=require("firebase-admin/storage");
const {onDocumentCreated,onDocumentUpdated,onDocumentWritten}=require("firebase-functions/v2/firestore");
const {onSchedule}=require("firebase-functions/v2/scheduler");
const {recordJob}=require("./platform-operations-insights.js");
const {runScheduledMonitoring:runPlatformOperationsMonitoring}=require("./platform-operations-monitor.js");
const {onCall,onRequest,HttpsError}=require("firebase-functions/v2/https");
const {defineSecret}=require("firebase-functions/params");
const {setGlobalOptions}=require("firebase-functions/v2");
setGlobalOptions({region:"asia-southeast1"});
const {createPracticeService,PracticeError}=require("./practice-service.js");
const {createTeachingAccessService}=require("./teaching-access-service.js");
const {createMonitoringService}=require("./monitoring-service.js");
const {legacyStudentRecordsForAccount}=require("./legacy-student-identity.js");
initializeApp();
const db=getFirestore();
const {createPlatformAccountDiagnostics,studioDiagnosticReason,clientCorrelation,isCorrelatedService}=require("./platform-account-diagnostics.js");
const platformAccountDiagnostics=createPlatformAccountDiagnostics({db,FieldValue,Timestamp});
const messaging=getMessaging();
const {browserPushEligible,nativePushProofMessage,nativePushEligible,nativeInboxSignal}=require("./push-transport-policy.js");
const practice=createPracticeService({db,Timestamp,resolveUser:uid=>getAuth().getUser(uid)});
const {createSchoolPracticeSeasonService}=require("./school-practice-season-service.js");
const schoolPractice=createSchoolPracticeSeasonService({
  db,Timestamp,resolveUser:uid=>getAuth().getUser(uid)
});
const teachingAccess=createTeachingAccessService({db,Timestamp});
const {createSchoolAI}=require("./school-ai-service.js");
const schoolAI=createSchoolAI({db,FieldValue,Timestamp,resolveUser:uid=>getAuth().getUser(uid)});
const {createLegacyLessonRecovery,createLegacySchoolSetup}=require("./legacy-lessons.js");
const legacyRecovery=createLegacyLessonRecovery({db,FieldValue,resolveUserByEmail:email=>getAuth().getUserByEmail(email)});
const legacySetup=createLegacySchoolSetup({db,FieldValue,resolveUserByEmail:email=>getAuth().getUserByEmail(email)});
const callOptions={region:"asia-southeast1",maxInstances:3,concurrency:10,timeoutSeconds:120,cors:["https://adminerva-org.github.io","https://reporeview-e7ca4.web.app","https://reporeview-e7ca4.firebaseapp.com"]};
const PLATFORM_PREVIEW_MUTATION=/^(create|update|upsert|edit|change|delete|archive|publish|unpublish|save|set|assign|grant|revoke|suspend|restore|import|deploy|submit|grade|review|approve|reject|reopen|close|start|end|activate|record|apply|write|link|unlink|accept|invite|enroll|remove|add|sync|finalize|release|lock|unlock|mark|request|cancel|reset|clear|purge|migrate|adopt|withdraw|return|enable|disable|refresh)/i;
const CLASS_TV_MUTATIONS=new Set(["officer_set","content_draft","content_publish","content_withdraw",
  "display_rotate_pin","display_access_code","display_rotate_code","display_disable","display_device_revoke","admin_display_disable",
  "rotate_display_channel_code","reveal_display_channel_code","activate_display_channel","disable_display_channel","revoke_display_channel_device","update_display_channel_presentation","update_display_channel_service_info","display_queue_open","display_queue_issue","display_queue_next","display_queue_finish","display_queue_close"]);
async function rejectPlatformPreviewMutation(request,{allowPlatformSchoolWrites=false,diagnosticsService=null}={}){
  if(allowPlatformSchoolWrites)return null;
  const uid=request?.auth?.uid,schoolId=String(request?.data?.schoolId||"").trim(),
    action=String(request?.data?.action||"").trim();
  if(!uid||!schoolId||!action||!(PLATFORM_PREVIEW_MUTATION.test(action)||
     diagnosticsService==="schoolClassTv"&&CLASS_TV_MUTATIONS.has(action)))return null;
  const authority=await platformAuthority({db,request});
  if(!authority.platformAdmin)return null;
  if(String(request?.data?.platformMode||"").trim().toLowerCase()==="assist")
    return {assist:true,uid,schoolId,action};
  throw new HttpsError("failed-precondition",
    "System Admin role preview is temporary. This school change was not saved. Choose Assist school for real, audited administrative changes.");
}
const DIAGNOSTIC_WRITE_ACTION=/^(?:save|sync|submit|finalize|create|update|upsert|deploy|grant|retire|suspend|restore|withdraw|close|open|mark|assign|publish|enable|disable|accept|approve|reconcile|enroll|grade|record|complete|finish|remove|archive|activate|register|revoke|reset)(?:$|[_A-Z-])/i;
const ADDITIONAL_DIAGNOSTIC_WRITES={
  schoolClassRecord:new Set(["release_final_grade"]),
  schoolAcademics:new Set(["set_primary_teacher","set_section_adviser","end_section_adviser","set_offering_roster_mode","review_student_section_placement","end_student_section_placement","bulk_enroll_students","bulk_assign_teachers","handover_offering","end_teacher_assignment","end_enrollment"]),
  schoolClassroomStream:new Set(["mute_student","unmute_student"]),
  schoolGithubEvidence:new Set(["request_revision"])
};
function safeCallable(handler,options={}){return async request=>{
  const startedAt=Date.now();
  let transactionObservation;
  try{
  const platformContext=await rejectPlatformPreviewMutation(request,options);
  // Strip observability-only metadata before the domain handler sees the request.
  let domainRequest=request;
  if(isCorrelatedService(options.diagnosticsService)&&request?.data&&Object.hasOwn(request.data,"_diagnostic")){
    const {_diagnostic,...data}=request.data;domainRequest={...request,data};
  }
  if(options.diagnosticsService==="schoolStudioProjects")domainRequest={...domainRequest,observeStudioTransaction:value=>{transactionObservation=value;}};
  const result=await handler(domainRequest);
  if(options.diagnosticsService&&(DIAGNOSTIC_WRITE_ACTION.test(String(request?.data?.action||""))||ADDITIONAL_DIAGNOSTIC_WRITES[options.diagnosticsService]?.has(request?.data?.action)||clientCorrelation(request,options.diagnosticsService).operationId)){
    // Diagnostics are best-effort and never block an academic save, assessment,
    // identity change or financial transaction.
    // This write is an operational side effect AFTER the canonical mutation.
    // The diagnostic service contains its own errors so an unavailable log
    // sink cannot turn an already-successful student save into a failed call.
    await platformAccountDiagnostics.recordServerProcess(request,{
      service:options.diagnosticsService,startedAt,status:"ok",transactionObservation
    });
  }
  if(platformContext?.assist){
    db.collection("platform_admin_assistance_audit").add({
      actorUid:platformContext.uid,schoolId:platformContext.schoolId,action:platformContext.action,
      source:"system_admin_assist",createdAt:FieldValue.serverTimestamp()
    }).catch(error=>console.warn("System Admin assist audit write failed",{code:error.code||"unknown"}));
  }
  return result;
}catch(error){await platformAccountDiagnostics.writeServerFailure(request,error,startedAt,options.diagnosticsService,transactionObservation);
  const allowed=["unauthenticated","permission-denied","invalid-argument","failed-precondition","resource-exhausted","unavailable","not-found","already-exists","data-loss"];if(allowed.includes(error.code)){const reason=studioDiagnosticReason(error);throw new HttpsError(error.code,error.message,reason?{diagnosticReason:reason}:undefined);}console.error("Staff request failed",{code:error.code||"internal"});throw new HttpsError("unavailable","This request could not finish. Your existing work is preserved; retry shortly.");}};}
async function legacyMcsCompatibilityAllowed(){
  const school=await db.doc("platform_schools/mcs-manila").get();
  return !school.exists||school.data().compatibilityMode!=="v4_only";
}
async function demoNotificationRestricted(uid){
  const designation=await db.doc("platform_test_accounts/"+uid).get();
  return designation.exists&&isDemoIdentityReservation(designation.data());
}
async function requireLegacyMcsCompatibility(request){
  if(request?.auth?.uid&&await demoNotificationRestricted(request.auth.uid))
    throw new HttpsError("permission-denied","This login is reserved for controlled demonstration access.");
  if(!(await legacyMcsCompatibilityAllowed()))
    throw new HttpsError("failed-precondition","Legacy MCS compatibility is disabled after the Adminerva 4.0 cutover.");
}
// 4.0 tenant API: requires server-verified active school membership for every call.
// Legacy 3.0 APIs remain untouched until a separately approved pilot cutover.
const {listVerifiedSchools,selectVerifiedSchool,platformAuthority,getSchoolContext,assertOrdinarySchoolIdentity,isDemoIdentityReservation,demoAdmissionReceipt,demoNavigationHint}=require("./tenant-access.js");
const {createTeacherBlueprintService}=require("./teacher-blueprints.js");
const teacherBlueprints=createTeacherBlueprintService({db});
exports.tenantSchools=onCall(callOptions,safeCallable(async request=>{
  if(request.data?.demoAdmissionCheck===true)return demoAdmissionReceipt({db,auth:getAuth(),request});
  const [schools,authority,legacySchool]=await Promise.all([
    listVerifiedSchools({db,request}),platformAuthority({db,request}),
    db.doc("platform_schools/mcs-manila").get()
  ]);
  const legacyCompatibilityAllowed=!authority.demoReserved&&(!legacySchool.exists||
    legacySchool.data().compatibilityMode!=="v4_only");
  let practicePilot=null;
  if(request.data?.includePracticePilot===true&&!authority.demoReserved&&!authority.platformAdmin&&!schools.length&&
     legacySchool.exists&&["active","pilot"].includes(legacySchool.data().state)){
    // Recover the Games context from a canonical membership even if its discovery index is missing.
    try{
      const ctx=await getSchoolContext({db,request,schoolId:"mcs-manila",roles:["student"]});
      practicePilot={schoolId:ctx.schoolId,name:legacySchool.data().displayName||"MCS pilot school",
        roles:ctx.roles,schoolState:ctx.schoolState,platformOverride:false};
    }catch(error){
      if(error.code!=="permission-denied")throw error;
      if(legacyCompatibilityAllowed){
        try{
          practicePilot=await practice.pilotSeason.pilotContext({
            ...request,data:{schoolId:"mcs-manila"}
          });
        }catch(pilotError){
          if(pilotError.code!=="permission-denied")throw pilotError;
        }
      }
    }
  }
  return {schools,selection:selectVerifiedSchool(schools,request.data?.preferredSchoolId),
    platformAdmin:authority.platformAdmin,legacyCompatibilityAllowed,practicePilot,
    ...(authority.demoReserved?{demoReserved:true,demoEntry:await demoNavigationHint({db,request})}:{})};
}));
exports.teacherBlueprints=onCall(callOptions,safeCallable(teacherBlueprints));
const {createPeopleDirectoryService,createInvitationAcceptanceService}=require("./people-directory.js");
const {createSchoolRosterActivationService}=require("./school-roster-activation.js");
const {createSchoolEnrollmentService}=require("./school-enrollment.js");
const {createPublicSchoolEnrollmentService}=require("./public-school-enrollment.js");
exports.peopleDirectory=onCall(callOptions,safeCallable(createPeopleDirectoryService({db}),{diagnosticsService:"peopleDirectory"}));
exports.activateSchoolRosterAccess=onCall(callOptions,safeCallable(createSchoolRosterActivationService({db})));
exports.schoolEnrollment=onCall(callOptions,safeCallable(createSchoolEnrollmentService({db}),{diagnosticsService:"schoolEnrollment"}));
const {createSchoolProfileService}=require("./school-profile.js");
exports.schoolProfile=onCall(callOptions,safeCallable(createSchoolProfileService({db})));

exports.publicSchoolEnrollment=onCall(callOptions,safeCallable(createPublicSchoolEnrollmentService({db})));
const {createSchoolLegacyDirectoryAdoptionService}=require("./school-legacy-directory-adoption.js");
exports.schoolLegacyDirectoryAdoption=onCall(callOptions,safeCallable(
  createSchoolLegacyDirectoryAdoptionService({db,resolveUserByEmail:email=>getAuth().getUserByEmail(email)})
));
const {createSchoolRosterSourceService}=require("./school-roster-source.js");
exports.schoolRosterSource=onCall(callOptions,safeCallable(createSchoolRosterSourceService({db})));
const {createSchoolAcademicsService}=require("./school-academics.js");
exports.schoolAcademics=onCall(callOptions,safeCallable(createSchoolAcademicsService({db}),{diagnosticsService:"schoolAcademics"}));
const {createSchoolAttendanceService}=require("./school-attendance.js");
exports.schoolAttendance=onCall(callOptions,safeCallable(createSchoolAttendanceService({db}),{diagnosticsService:"schoolAttendance"}));
const {createSchoolClassTvService}=require("./school-class-tv.js");
const {createClassTvPairingService,createClassTvReleaseService,createClassTvMediaService}=require("./school-class-tv-display.js");
const {createClassTvFeedService}=require("./school-class-tv-feed.js");
const {createClassTvHttpHandler}=require("./school-class-tv-http.js");
const {resolveAdvisoryRoster}=require("./school-academics.js");
const classTvPepper=defineSecret("ADMINERVA_CLASS_TV_PIN_PEPPER");
const classTvProxy=defineSecret("ADMINERVA_CLASS_TV_PROXY_TOKEN");
const classTvEnabled=()=>process.env.ADMINERVA_CLASS_TV_ENABLED==="true";
const {CANONICAL_SCOPE_MODE,lobbyRuntimeEnabled,departmentRuntimeEnabled,queueRuntimeEnabled}=require("./school-class-tv-policy.js");
const classTvPilot=()=>classTvEnabled()?CANONICAL_SCOPE_MODE:"";
const classTvCore={db,configuredPilot:classTvPilot,pairingSecret:()=>classTvPepper.value(),lobbyEnabled:()=>lobbyRuntimeEnabled(),departmentEnabled:()=>departmentRuntimeEnabled(),queueEnabled:()=>queueRuntimeEnabled()};
exports.schoolClassTv=onCall({...callOptions,secrets:[classTvPepper]},safeCallable(
  createSchoolClassTvService({...classTvCore,resolveRoster:resolveAdvisoryRoster}),{diagnosticsService:"schoolClassTv"}
));
exports.schoolClassTvDisplay=onRequest({
  region:"asia-southeast1",invoker:"private",cors:false,maxInstances:2,concurrency:8,timeoutSeconds:15,
  secrets:[classTvPepper,classTvProxy]
},createClassTvHttpHandler({
  pair:createClassTvPairingService(classTvCore),feed:createClassTvFeedService(classTvCore),
  release:createClassTvReleaseService(classTvCore),media:createClassTvMediaService(classTvCore),
  configuredOrigin:()=>classTvEnabled()?process.env.ADMINERVA_CLASS_TV_DISPLAY_ORIGIN:"",
  proxySecret:()=>classTvProxy.value()
}));

const {createSchoolAssessmentService,matchingRolloutConfiguration}=require("./school-assessments.js");
// Explicit school allowlist; absent, malformed or disabled settings fail closed.
const identificationDeploymentEnabled=schoolId=>process.env.ADMINERVA_IDENTIFICATION_DEPLOYMENT_ENABLED==="true"&&
  String(process.env.ADMINERVA_IDENTIFICATION_DEPLOYMENT_SCHOOLS||"").split(",").map(value=>value.trim()).includes(schoolId);
const matchingRollout=matchingRolloutConfiguration(process.env);
exports.schoolAssessments=onCall(callOptions,safeCallable(createSchoolAssessmentService({db,identificationDeploymentEnabled,...matchingRollout}),{diagnosticsService:"schoolAssessments"}));
// Native sign-in stays fail-closed until signed-client and school acceptance.
const {createNativeClientHandoffService}=require("./native-client-handoff.js");
const {createNativeHandoffLimiter}=require("./native-handoff-rate-limit.js");
const {nativePilotConfiguration}=require("./native-pilot-configuration.js");
const nativePilot=nativePilotConfiguration(process.env,{db});
const nativeHandoffLimiter=createNativeHandoffLimiter({
 db,Timestamp,secret:nativePilot.rateSecret
});
const nativeHandoffHandler=createNativeClientHandoffService({
  db,auth:getAuth(),Timestamp,
  enabled:nativePilot.enabled,
  clientKindEnabled:nativePilot.clientKindEnabled,
  nativeAccountAllowed:nativePilot.nativeAccountAllowed,
  passwordEnabled:nativePilot.passwordEnabled,
  passwordAccountAllowed:nativePilot.passwordAccountAllowed,
  limiter:nativeHandoffLimiter
});
const {createNativeDeviceResume}=require("./native-device-resume.js");
const nativeDeviceResume=createNativeDeviceResume({
 db,Timestamp,auth:getAuth(),limit:nativeHandoffLimiter,
 // Independent opt-in pilot, off unless exact accounts and edge readiness are configured.
 enabled:nativePilot.persistentResumeEnabled,accountAllowed:nativePilot.persistentResumeAccountAllowed,
 validatePassword:async request=>(await nativeHandoffHandler.verifyPasswordEnrollment({...request,data:{action:"password_sign_in",expectedUid:request.auth.uid,clientKind:"android"}})).state,
 validateStored:async row=>(await nativeHandoffHandler({data:{action:"validate",expectedUid:row.uid,clientKind:"android"},auth:{uid:row.uid,token:{
  email:row.email,email_verified:true,auth_time:row.passwordAt,adminerva_native_handoff:1,adminerva_native_kind:"android",
  adminerva_native_password:1,adminerva_native_password_at:row.passwordAt,firebase:{sign_in_provider:"custom"}
 }}})).state
});
async function validateNativeAdmission(request){
 if(request?.data?.action==="validate"&&Object.hasOwn(request?.auth?.token||{},"adminerva_native_resume_id")){
  const claim=await nativeDeviceResume.validateClaim(request);
  if(claim.state!=="valid")return claim;
 }
 return nativeHandoffHandler(request);
}
const {createNativePushRegistration}=require("./native-push-registration.js");
const nativePushRegistration=createNativePushRegistration({
 db,Timestamp,validateSession:validateNativeAdmission,
 limitRevocation:(request,clock)=>nativeHandoffLimiter(request,request.auth.token.adminerva_native_password===1?"password_validate":"validate",clock),
 // Independent registration/delivery gates default off and require exact pilot accounts.
 enabled:nativePilot.nativePushEnabled,accountAllowed:nativePilot.nativePushAccountAllowed,deliveryEnabled:nativePilot.nativePushDeliveryEnabled,
 sendProof:async({kind,token,nonce})=>{
  const message=nativePushProofMessage(kind,nonce);
  if(!message)throw Error("Device verification transport unavailable.");
  await messaging.send({...message,token});
 }
});
exports.nativeClientHandoff=onCall(
 {...callOptions,cors:[...callOptions.cors,"https://localhost","capacitor://localhost"],secrets:[defineSecret("ADMINERVA_NATIVE_HANDOFF_RATE_SECRET")],maxInstances:1,concurrency:5,timeoutSeconds:20},
 safeCallable(request=>{
  const action=request?.data?.action;
  if(["native_resume_status","enroll_native_resume","begin_native_resume","redeem_native_resume","revoke_native_resume"].includes(action))return nativeDeviceResume.handle(request);
  if(["native_push_status","register_native_push","revoke_native_push","request_native_push_proof","confirm_native_push","activate_native_push"].includes(action))return nativePushRegistration(request);
  return validateNativeAdmission(request);
 })
);

// Teacher Open/Close writes a durable outbox atomically with its exam state.
// Delivery and roster capture must never block the teacher's callable.
const {createSchoolStudioExamSessionFanout}=require("./school-studio-exam-fanout.js");
exports.schoolStudioExamSessionFanout=onDocumentCreated({
  document:"schools/{schoolId}/studio_exam_session_events/{eventId}",
  region:"asia-southeast1",retry:true,maxInstances:3,concurrency:1,timeoutSeconds:300
},createSchoolStudioExamSessionFanout({db}));
const {createSchoolAssessmentMigrationService}=require("./school-assessment-migration.js");
exports.schoolAssessmentMigration=onCall(callOptions,safeCallable(createSchoolAssessmentMigrationService({db,resolveUsers:async uids=>(await getAuth().getUsers(uids.map(uid=>({uid})))).users})));
const {createSchoolStudentProfileService}=require("./school-student-profile.js");
exports.schoolStudentProfile=onCall(callOptions,safeCallable(createSchoolStudentProfileService({db})));
const {createSchoolStudentRecordsService}=require("./school-student-records.js");
exports.schoolStudentRecords=onCall(callOptions,safeCallable(createSchoolStudentRecordsService({db})));
const {createSchoolAnnouncementsService,createPlatformAnnouncementsService}=require("./school-announcements.js");
exports.schoolAnnouncements=onCall(callOptions,safeCallable(createSchoolAnnouncementsService({db})));
exports.platformAnnouncements=onCall(callOptions,safeCallable(createPlatformAnnouncementsService({db})));
const {runScheduledAnnouncements}=require("./scheduled-announcements.js");
exports.scheduledAnnouncements=onSchedule({region:"asia-southeast1",schedule:"every 5 minutes",timeZone:"Etc/UTC",timeoutSeconds:240,maxInstances:1,concurrency:1,retryCount:0},async()=>recordJob({db,name:"scheduledAnnouncements",run:()=>runScheduledAnnouncements({db})}));
const {createSchoolClassroomStreamService}=require("./school-classroom-stream.js");
exports.schoolClassroomStream=onCall(callOptions,safeCallable(createSchoolClassroomStreamService({db}),{diagnosticsService:"schoolClassroomStream"}));
const {createSchoolStudioProjectService}=require("./school-studio-projects.js");
const {createSchoolStudioSubmissionService}=require("./school-studio-submissions.js");
const {createStudioAssessmentVariantService}=require("./studio-assessment-variants.js");
const {createSchoolStudioAssessmentVariantService}=require("./school-studio-assessment-variants.js");
exports.schoolStudioProjects=onCall(callOptions,safeCallable(createSchoolStudioProjectService({db}),{diagnosticsService:"schoolStudioProjects"}));
exports.schoolStudioSubmissions=onCall(callOptions,safeCallable(createSchoolStudioSubmissionService({db}),{diagnosticsService:"schoolStudioSubmissions"}));
exports.studioAssessmentVariant=onCall(callOptions,safeCallable(createStudioAssessmentVariantService({db,Timestamp,resolveUser:uid=>getAuth().getUser(uid)})));
exports.schoolStudioAssessmentVariant=onCall(callOptions,safeCallable(createSchoolStudioAssessmentVariantService({db}),{diagnosticsService:"schoolStudioAssessmentVariant"}));
const {createStudioAutoVerification}=require("./studio-auto-verification.js");
const studioAutoVerification=createStudioAutoVerification({db});
const verificationTriggerOptions={
  region:"asia-southeast1",timeoutSeconds:120,memory:"512MiB",maxInstances:4,concurrency:1
};
async function runStudioVerification(handler,event){
  try{return await handler(event);}
  catch(error){
    console.error("Studio automatic verification failed",{message:error?.message||String(error)});
    if(event.data?.ref)await event.data.ref.set({verification:{
      verificationVersion:"studio-auto-verification-v1",verifiedAt:Date.now(),
      status:"verification_error",matchesSubmittedSource:true,
      limitations:["Automatic verification could not finish: "+String(error?.message||"unknown error").slice(0,600)]
    }},{merge:true});
  }
}
exports.verifyLegacyStudioSubmission=onDocumentCreated({
  ...verificationTriggerOptions,
  document:"studio_submissions/{submissionId}/versions/{version}"
},event=>runStudioVerification(studioAutoVerification.enrichLegacy,event));
exports.verifySchoolStudioSubmission=onDocumentCreated({
  ...verificationTriggerOptions,
  document:"schools/{schoolId}/studio_submissions/{submissionId}/versions/{version}"
},event=>runStudioVerification(studioAutoVerification.enrichSchool,event));
const {createStudioSubmissionVerificationService}=require("./studio-submission-verification.js");
exports.studioSubmissionVerification=onCall(callOptions,safeCallable(
  createStudioSubmissionVerificationService({db})
));
const {createSchoolClassRecordService}=require("./school-class-record.js");
exports.schoolClassRecord=onCall(callOptions,safeCallable(createSchoolClassRecordService({
  db,
  resolveUsers:async uids=>(await getAuth().getUsers(uids.map(uid=>({uid})))).users
}),{diagnosticsService:"schoolClassRecord"}));
const {createSchoolStudentClassRecordService}=require("./school-student-class-record.js");
exports.schoolStudentClassRecord=onCall(callOptions,safeCallable(createSchoolStudentClassRecordService({
  db,
  resolveUsers:async uids=>(await getAuth().getUsers(uids.map(uid=>({uid})))).users
})));
const {createSchoolClassRecordAdminService}=require("./school-class-record-admin.js");
exports.schoolClassRecordAdmin=onCall(callOptions,safeCallable(createSchoolClassRecordAdminService({
  db,resolveUsers:async uids=>(await getAuth().getUsers(uids.map(uid=>({uid})))).users
}),{diagnosticsService:"schoolClassRecordAdmin"}));
const {createSchoolGradebookService}=require("./school-gradebook.js");
exports.schoolGradebook=onCall(callOptions,safeCallable(createSchoolGradebookService({db}),{diagnosticsService:"schoolGradebook"}));
const {createSchoolAssessmentConversationService}=require("./school-assessment-conversation.js");
exports.schoolAssessmentConversation=onCall(callOptions,safeCallable(createSchoolAssessmentConversationService({db})));

const {createSchoolAssessmentSubmissionService}=require("./school-assessment-submissions.js");
exports.schoolAssessmentSubmissions=onCall(callOptions,safeCallable(createSchoolAssessmentSubmissionService({db}),{diagnosticsService:"schoolAssessmentSubmissions"}));
const {createSchoolGithubEvidenceService}=require("./school-github-evidence.js");
exports.schoolGithubEvidence=onCall(callOptions,safeCallable(createSchoolGithubEvidenceService({db}),{diagnosticsService:"schoolGithubEvidence"}));
const {createSchoolReclaimService}=require("./school-reclaims.js");
exports.schoolReclaims=onCall(callOptions,safeCallable(createSchoolReclaimService({db})));
exports.acceptSchoolInvitation=onCall(callOptions,safeCallable(createInvitationAcceptanceService({db})));
const {createPlatformSchoolService}=require("./platform-schools.js");
exports.platformSchools=onCall(callOptions,safeCallable(createPlatformSchoolService({db}),{allowPlatformSchoolWrites:true}));
const {createPlatformUserService}=require("./platform-users.js");
exports.platformUsers=onCall(callOptions,safeCallable(createPlatformUserService({db,auth:getAuth()}),{diagnosticsService:"platformUsers"}));
// Secret-bearing requests must not enter the general diagnostic wrapper.
// Provision this secret before merging/deploying the vault release.
const demoVaultKey=defineSecret("ADMINERVA_DEMO_VAULT_KEY");
const {createDemoCredentialVault,parseDemoVaultKey}=require("./demo-credential-vault.js");
const demoCredentialVault=createDemoCredentialVault({db,auth:getAuth(),FieldValue,resolveKey:()=>parseDemoVaultKey(demoVaultKey.value())});
exports.platformDemoCredentials=onCall({...callOptions,secrets:[demoVaultKey],maxInstances:1,concurrency:5},async request=>{
  try{return await demoCredentialVault(request);}
  catch(error){
    if(error?.name==="TenantAccessError"&&["unauthenticated","permission-denied","invalid-argument","failed-precondition","not-found","unavailable"].includes(error.code))
      throw new HttpsError(error.code,error.message);
    // Never log request data, raw exceptions or secret values.
    throw new HttpsError("unavailable","The demo credential operation could not finish. Check the saved status before retrying.");
  }
});
// Platform-only timeline reads; individual users may append bounded, code-free diagnostics.
exports.platformAccountDiagnostics=onCall(callOptions,safeCallable(platformAccountDiagnostics.service));
const {createPlatformOperationsService}=require("./platform-operations.js");
const {createCloudMetricsReader}=require("./platform-cloud-metrics.js");
const cloudMetrics=createCloudMetricsReader({enabled:process.env.ADMINERVA_CLOUD_METRICS_ENABLED==="true",projectId:process.env.GCLOUD_PROJECT||process.env.GOOGLE_CLOUD_PROJECT||"",getToken:async()=>(await getApp().options.credential.getAccessToken()).access_token});
const {createBillingReader}=require("./platform-billing-metrics.js");
const billingMetrics=createBillingReader({enabled:process.env.ADMINERVA_BILLING_METRICS_ENABLED==="true",projectId:process.env.GCLOUD_PROJECT||process.env.GOOGLE_CLOUD_PROJECT||"",view:process.env.ADMINERVA_BILLING_VIEW||"",location:process.env.ADMINERVA_BILLING_LOCATION||"",getToken:async()=>(await getApp().options.credential.getAccessToken()).access_token});
exports.platformOperations=onCall(callOptions,safeCallable(createPlatformOperationsService({db,auth:getAuth(),diagnostics:platformAccountDiagnostics,FieldValue,cloudMetrics,billingMetrics})));
const {createPlatformAgency}=require("./platform-agency.js");
exports.platformAgency=onCall(callOptions,safeCallable(createPlatformAgency({db,FieldValue})));
const {createRuntimeLab}=require("./platform-runtime-lab.js");
const runtimeLab=createRuntimeLab({db,resolveUser:uid=>getAuth().getUser(uid)});
exports.platformRuntimeLab=onCall({...callOptions,maxInstances:1,timeoutSeconds:20},safeCallable(runtimeLab.service));
exports.platformRuntimeLabRedeem=onCall({...callOptions,maxInstances:1,timeoutSeconds:20,cors:false},safeCallable(runtimeLab.redeem));
const browserJavaRollout=require("./studio-browser-java-rollout.js").createStudioBrowserJavaRollout({db});
exports.studioBrowserJavaRollout=onCall(callOptions,safeCallable(browserJavaRollout));
const {createPlatformAgencyWorker}=require("./platform-agency-worker.js");
// Capability-only, bounded one-shot endpoint; no Firebase Admin or provider credentials leave the backend.
exports.platformAgencyWorker=onCall({...callOptions,maxInstances:1,concurrency:10,timeoutSeconds:20,cors:false},safeCallable(createPlatformAgencyWorker({db,FieldValue,resolveUser:uid=>getAuth().getUser(uid)})));
exports.platformNotificationDiagnostics=onDocumentCreated({
  document:"notifications/{uid}/items/{notificationId}",region:"asia-southeast1",maxInstances:2,concurrency:10
},async event=>platformAccountDiagnostics.recordNotificationDelivered(event.params.uid,event.params.notificationId));

const {createMcsPilotControlService}=require("./mcs-pilot-control.js");
exports.mcsPilotControl=onCall(callOptions,safeCallable(createMcsPilotControlService({db,auth:getAuth()})));
const {createSchoolSupportService}=require("./school-support.js");
const storageBucket=()=>getStorage().bucket();
exports.schoolSupport=onCall(callOptions,safeCallable(createSchoolSupportService({db,bucket:storageBucket})));
const {createSchoolFilePolicyService}=require("./school-file-policy.js");
exports.schoolFilePolicy=onCall(callOptions,safeCallable(createSchoolFilePolicyService({db})));
const {createSchoolDataExportService}=require("./school-data-export.js");
exports.schoolDataExport=onCall(callOptions,safeCallable(createSchoolDataExportService({db})));
const {createSchoolAnalyticsService}=require("./school-analytics.js");
exports.schoolAnalytics=onCall(callOptions,safeCallable(createSchoolAnalyticsService({db})));
const {createPilotStudioResearchService,platformPilotResearchOverview,cleanupPilotResearch}=require("./pilot-studio-research.js");
exports.schoolPilotResearch=onCall(callOptions,safeCallable(createPilotStudioResearchService({db,FieldValue,Timestamp})));
exports.platformPilotResearchOverview=onCall(callOptions,safeCallable(request=>platformPilotResearchOverview({db,request})));
const {createSchoolResearchInvitationService}=require("./school-research-invitation.js");
exports.schoolResearchInvitation=onCall({...callOptions,timeoutSeconds:50},safeCallable(createSchoolResearchInvitationService({db})));
const {createSchoolPracticeAnalyticsService}=require("./school-practice-analytics.js");
exports.schoolPracticeAnalytics=onCall(callOptions,safeCallable(createSchoolPracticeAnalyticsService({db})));
const {createSchoolPracticePackService}=require("./school-practice-packs.js");
exports.schoolPracticePacks=onCall(callOptions,safeCallable(createSchoolPracticePackService({db,Timestamp})));
const {createSchoolTeacherAnalyticsService}=require("./school-teacher-analytics.js");
exports.schoolTeacherAnalytics=onCall(callOptions,safeCallable(createSchoolTeacherAnalyticsService({db})));
const {createSchoolCutoverReadinessService}=require("./school-cutover-readiness.js");
exports.schoolCutoverReadiness=onCall(callOptions,safeCallable(createSchoolCutoverReadinessService({db})));
const {createSchoolOnboardingReadinessService}=require("./school-onboarding-readiness.js");
exports.schoolOnboardingReadiness=onCall(callOptions,safeCallable(createSchoolOnboardingReadinessService({db})));
const {createSchoolFileRetentionJob}=require("./school-file-retention.js");
const schoolFileRetention=createSchoolFileRetentionJob({db,bucket:storageBucket,Timestamp,FieldValue});
exports.schoolFileRetentionCleanup=onSchedule({
  schedule:"every 6 hours",timeZone:"Asia/Manila",region:"asia-southeast1",
  maxInstances:1,timeoutSeconds:300
},event=>recordJob({db,name:"schoolFileRetentionCleanup",run:()=>schoolFileRetention(event)}));
const {createSchoolPlanningService}=require("./school-planning.js");
exports.schoolPlanning=onCall(callOptions,safeCallable(createSchoolPlanningService({db})));
const {createSchoolPilotSandboxService}=require("./school-pilot-sandbox.js");
exports.schoolPilotSandbox=onCall(callOptions,safeCallable(createSchoolPilotSandboxService({db})));
const {createSchoolScheduleService}=require("./school-schedules.js");
exports.schoolSchedules=onCall(callOptions,safeCallable(createSchoolScheduleService({db})));
const {createSchoolReferenceService}=require("./school-references.js");
exports.schoolReferences=onCall(callOptions,safeCallable(createSchoolReferenceService({db})));
const {createSchoolSharedReferenceService}=require("./school-shared-references.js");
exports.schoolSharedReferences=onCall(callOptions,safeCallable(createSchoolSharedReferenceService({db})));
exports.schoolAI=onCall(callOptions,safeCallable(schoolAI));
exports.legacyLessonRecovery=onCall(callOptions,safeCallable(async request=>{await requireLegacyMcsCompatibility(request);return legacyRecovery(request);}));
exports.legacySchoolSetup=onCall(callOptions,safeCallable(async request=>{await requireLegacyMcsCompatibility(request);return legacySetup(request);}));
exports.pushTestPing=onCall(callOptions,async request=>{
  const uid=request.auth?.uid;
  if(!uid)throw new HttpsError("unauthenticated","Sign in before sending a test notification.");
  if(await demoNotificationRestricted(uid))
    throw new HttpsError("permission-denied","Demo account notifications are disabled.");
  const devices=await db.collection("push_devices").where("ownerUid","==",uid).limit(12).get();
  const active=devices.docs.filter(device=>browserPushEligible(device.data(),uid));
  if(!active.length)throw new HttpsError("failed-precondition","No enabled Adminerva push devices are registered for this account.");
  let sent=0;
  await Promise.all(active.map(async device=>{
    try{
      await messaging.send({
        token:device.data().token,
        data:{
          adminervaKind:"test_ping",
          title:"Adminerva test notification",
          body:"Push notifications are working on this device.",
          target:pushBaseUrl+"student-settings.html#notifications",
          autoCloseMs:"15000"
        },
        webpush:{headers:{TTL:"60",Urgency:"high"}}
      });
      sent++;
    }catch(error){
      if(["messaging/registration-token-not-registered","messaging/invalid-registration-token"].includes(error.code))
        await device.ref.delete().catch(()=>{});
      else console.warn("Test push delivery failed",{uid,code:error.code||"unknown"});
    }
  }));
  if(!sent)throw new HttpsError("unavailable","No registered device accepted the test notification. Re-enable notifications on a device and try again.");
  return {sent};
});
async function rebuildStudentAccess(email,expectedUid=null){
  const normalized=String(email||"").toLowerCase().trim();
  if(!normalized)return;
  let user;
  try{user=expectedUid?await getAuth().getUser(expectedUid):await getAuth().getUserByEmail(normalized);}
  catch(error){if(error.code==="auth/user-not-found")return;throw error;}
  if(String(user.email||"").toLowerCase().trim()!==normalized)
    throw Error("Student access refresh account email changed.");
  if(await demoNotificationRestricted(user.uid))return;
  const resolved=await legacyStudentRecordsForAccount({
    db,uid:user.uid,email:normalized,schoolId:"mcs-manila",maxRecords:50,
    resolveUser:uid=>getAuth().getUser(uid)
  });
  const active=resolved.records;
  const profiles=active.map(record=>({
    id:record.id,
    section:String(record.data?.section||"").trim(),
    name:String(record.data?.name||record.data?.studentName||"Student").slice(0,140),
    repoUrl:String(record.data?.repoUrl||"").trim().slice(0,300),
    githubUsername:String(record.data?.githubUsername||"").trim().replace(/^@/,"").slice(0,100),
    accountUid:user.uid
  })).filter(record=>record.section);
  const sections=[...new Set(profiles.map(record=>record.section))].slice(0,40);
  const studentIds=active.map(record=>record.id).slice(0,50);
  await db.doc("student_access/"+user.uid).set({
    ownerUid:user.uid,email:normalized,sections,studentIds,profiles,
    identitySource:resolved.source,updatedAt:FieldValue.serverTimestamp()
  });
  return {sections,studentIds,profiles,identitySource:resolved.source};
}
exports.refreshStudentAccess=onCall(callOptions,async request=>{
  await requireLegacyMcsCompatibility(request);
  const uid=request.auth?.uid,email=String(request.auth?.token?.email||"").toLowerCase().trim();
  if(!uid||request.auth?.token?.email_verified!==true||!email)
    throw new HttpsError("unauthenticated","Use a verified school account before loading assignments.");
  const result=await rebuildStudentAccess(email,uid);
  if(!result){
    await db.doc("student_access/"+uid).set({
      ownerUid:uid,email,sections:[],studentIds:[],profiles:[],
      identitySource:"none",updatedAt:FieldValue.serverTimestamp()
    });
    return {sections:[],studentIds:[],profiles:[],identitySource:"none"};
  }
  return result;
});
exports.prepareRecoveredGithubLink=onCall(callOptions,async request=>{
  await requireLegacyMcsCompatibility(request);
  const uid=request.auth?.uid,email=String(request.auth?.token?.email||"").toLowerCase().trim(),
    githubProviderUid=String(request.data?.githubProviderUid||"").trim();
  if(!uid||request.auth?.token?.email_verified!==true||!email)
    throw new HttpsError("unauthenticated","Use your verified school account before reconnecting GitHub.");
  if(!/^[0-9]{1,32}$/.test(githubProviderUid))
    throw new HttpsError("invalid-argument","Verify the GitHub account again before transferring the recovered connection.");
  const member=await db.doc("schools/mcs-manila/memberships/"+uid).get();
  if(!member.exists||member.data()?.status!=="active"||
     !Array.isArray(member.data()?.roles)||!member.data().roles.includes("student"))
    throw new HttpsError("permission-denied","This account is not an active recovered student.");
  const personId=String(member.data()?.personId||"").trim();
  if(!personId)throw new HttpsError("failed-precondition","The school person link is missing.");
  const person=await db.doc("schools/mcs-manila/people/"+personId).get();
  const data=person.data()||{};
  if(!person.exists||data.status!=="active"||data.kind!=="student"||data.authUid!==uid)
    throw new HttpsError("failed-precondition","The canonical student identity is not current.");
  const previous=[...new Set((Array.isArray(data.previousAuthUids)?data.previousAuthUids:[])
    .map(value=>String(value||"").trim()).filter(value=>value&&value!==uid))].slice(-20);
  if(!data.accountRecoveredAt||!previous.length)return {released:0,recovered:false};
  const authAdmin=getAuth();
  let released=0;
  for(const oldUid of previous){
    try{
      const oldUser=await authAdmin.getUser(oldUid);
      const github=oldUser.providerData.find(provider=>
        provider.providerId==="github.com"&&String(provider.uid||"")===githubProviderUid);
      if(github){
        await authAdmin.updateUser(oldUid,{providersToUnlink:["github.com"]});
        released++;
      }
    }catch(error){
      if(error?.code==="auth/user-not-found")continue;
      throw error;
    }
  }
  if(released){
    await db.collection("schools/mcs-manila/directory_audit").add({
      schoolId:"mcs-manila",personId,actorUid:uid,targetUid:uid,
      action:"recovered_github_provider_released",releasedProviders:released,
      githubProviderUid,createdAt:FieldValue.serverTimestamp()
    });
  }
  return {released,recovered:true};
});
exports.studentAccessChanged=onDocumentWritten({document:"students/{studentId}",region:"asia-southeast1",maxInstances:2,concurrency:10},async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const emails=[event.data?.before.data()?.email,event.data?.after.data()?.email]
    .map(value=>String(value||"").toLowerCase().trim()).filter(Boolean);
  await Promise.all([...new Set(emails)].map(email=>rebuildStudentAccess(email)));
});
exports.teachingRosterChanged=onDocumentWritten({document:"students/{studentId}",region:"asia-southeast1",maxInstances:2,concurrency:10},async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  return teachingAccess.synchronize(event.params.studentId);
});
const practiceOptions={region:"asia-southeast1",maxInstances:3,concurrency:20,timeoutSeconds:30,
  cors:["https://adminerva-org.github.io","https://reporeview-e7ca4.web.app","https://reporeview-e7ca4.firebaseapp.com"]};
for(const [name,action] of Object.entries({practiceSession:"acquire",practiceStart:"start",practicePredict:"predict",practiceComplete:"complete",practiceHub:"hub",practiceSeasonSession:"acquireSeason",practiceMissionStart:"startSeason",practiceMissionSubmit:"submitSeason",practicePreferences:"preferences"}))
  exports[name]=onCall(practiceOptions,async request=>{
    try{await requireLegacyMcsCompatibility(request);return await practice[action](request);}
    catch(error){
      if(error instanceof HttpsError)throw error;
      if(error instanceof PracticeError)throw new HttpsError(error.code,error.message,error.details);
      console.error("Practice request failed",{action,code:error.code||"internal"});
      throw new HttpsError("unavailable","Practice could not complete this request. Your score has not been published; retry the same challenge safely.");
    }
  });
for(const [name,action] of Object.entries({
  schoolPracticeSeasonSession:"acquireSeason",
  schoolPracticeHub:"hub",
  schoolPracticeMissionStart:"startSeason",
  schoolPracticeMissionSubmit:"submitSeason",
  schoolPracticePreferences:"preferences"
}))
  exports[name]=onCall(practiceOptions,async request=>{
    try{
      if(request.data?.practicePilot===true){
        if(request.auth?.uid)await assertOrdinarySchoolIdentity({db,uid:request.auth.uid});
        // Compatibility is scoped to the verified MCS roster, never a grant of school-wide access.
        return await practice.pilotSeason[action](request);
      }
      return await schoolPractice[action](request);
    }
    catch(error){
      if(error instanceof PracticeError)throw new HttpsError(error.code,error.message,error.details);
      if(["unauthenticated","permission-denied","invalid-argument","failed-precondition","resource-exhausted","not-found"].includes(error.code))
        throw new HttpsError(error.code,error.message);
      console.error("School Practice request failed",{action,code:error.code||"internal"});
      throw new HttpsError("unavailable","School Practice could not complete this request. Saved progress is unchanged; retry safely.");
    }
  });
exports.practicePlatformLeaderboard=onCall(practiceOptions,async()=>{
  try{return await schoolPractice.publicLeaderboard();}
  catch(error){
    if(error instanceof PracticeError)throw new HttpsError(error.code,error.message,error.details);
    console.error("Platform Practice leaderboard failed",{code:error.code||"internal"});
    throw new HttpsError("unavailable","Global Games rankings are temporarily unavailable. Try again shortly.");
  }
});
// Dedicated test-only observational data has independent, bounded retention.
exports.platformOperationsMonitoring=onSchedule({region:"asia-southeast1",schedule:"every 60 minutes",timeZone:"Etc/UTC",timeoutSeconds:180,maxInstances:1,concurrency:1,retryCount:0},async()=>runPlatformOperationsMonitoring({db,FieldValue,diagnostics:platformAccountDiagnostics}));
exports.platformDiagnosticRetention=onSchedule({
  region:"asia-southeast1",schedule:"20 3 * * *",timeZone:"Etc/UTC",timeoutSeconds:300,maxInstances:1,concurrency:1,retryCount:0
},async()=>recordJob({db,name:"platformDiagnosticRetention",run:()=>platformAccountDiagnostics.cleanup()}));
exports.pilotResearchRetention=onSchedule({region:"asia-southeast1",schedule:"every 60 minutes",timeZone:"Etc/UTC",timeoutSeconds:240,maxInstances:1,concurrency:1,retryCount:0},async()=>recordJob({db,name:"pilotResearchRetention",run:()=>cleanupPilotResearch({db,Timestamp})}));
const monitoring=createMonitoringService({db,Timestamp,FieldValue,resolveUsers:async uids=>(await getAuth().getUsers(uids.map(uid=>({uid})))).users});
exports.monitoringMaintenance=onSchedule({region:"asia-southeast1",schedule:"every 60 minutes",timeZone:"Etc/UTC",timeoutSeconds:240,maxInstances:1,concurrency:1,retryCount:0},async()=>recordJob({db,name:"monitoringMaintenance",run:async()=>{
  if(!(await legacyMcsCompatibilityAllowed()))return "platform_job_skipped";
  return monitoring.runScheduled();
}}));
exports.activityConsentChanged=onDocumentWritten({document:"activity_preferences/{ownerUid}",region:"asia-southeast1",maxInstances:1,concurrency:1,timeoutSeconds:120},async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  return monitoring.applyConsentChange(event.params.ownerUid,event.data?.before.data()?.studentId);
});
const BOOTSTRAP_ADMIN_EMAIL="babaynike2013@gmail.com";
// Bug reports are always administrator-directed. Legacy reports have admin scope.
const reportAudience=issue=>issue.category==="Bug"?"admin":issue.audience==="teacher"?"teacher":"admin";
const cleanId=value=>String(value||"").replace(/[^a-zA-Z0-9_-]/g,"_").slice(0,150);
async function byEmail(email){
  if(typeof email!=="string"||!email)return null;
  try{return (await getAuth().getUserByEmail(email.toLowerCase())).uid}
  catch(error){if(error.code!=="auth/user-not-found")console.warn("User resolution failed",error.code);return null}
}
async function activeAdminEmails(){
  const records=await db.collection("staff_access").where("role","==","admin").limit(20).get();
  return [...new Set([BOOTSTRAP_ADMIN_EMAIL,...records.docs.map(record=>record.data()).filter(record=>record.status==="active"&&typeof record.email==="string").map(record=>record.email.toLowerCase())])];
}
async function administratorIds(){
  return [...new Set((await Promise.all((await activeAdminEmails()).map(byEmail))).filter(Boolean))];
}
async function isAdministratorRequest(request){
  const email=String(request.auth?.token?.email||"").toLowerCase();
  if(!request.auth?.uid||request.auth?.token?.email_verified!==true||!email)return false;
  const authority=await platformAuthority({db,request});
  if(authority.demoReserved)return false;
  if(authority.platformAdmin===true)return true;
  if(!(await legacyMcsCompatibilityAllowed()))return false;
  if(email===BOOTSTRAP_ADMIN_EMAIL)return true;
  const snapshot=await db.doc("staff_access/"+email).get();
  const data=snapshot.exists?snapshot.data():null;
  return data?.email===email&&data?.status==="active"&&data?.role==="admin";
}
async function teacherIds(section){
  const administrators=await administratorIds();
  if(typeof section!=="string"||!section)return administrators;
  const records=await db.collection("staff_access").where("sections","array-contains",section).get();
  const emails=records.docs.map(record=>record.data()).filter(record=>record.role==="teacher"&&record.status==="active").map(record=>record.email);
  return [...new Set([...administrators,...await Promise.all(emails.map(byEmail))].filter(Boolean))];
}
async function audienceIds(issue){
  return reportAudience(issue)==="admin"?administratorIds():teacherIds(issue.section);
}
const pushTypes=new Set(["assessment","submission","grade","grading","issue","release"]);
const pushBaseUrl="https://adminerva-org.github.io/Adminerva/";
const pushPages=new Set([
  "issues.html","student-assessments.html","gradebook.html","repofetch.html",
  "submissions.html","student-dashboard.html","patch-notes.html","assessment-evidence-review.html"
]);
function pushTarget(target){
  const value=String(target||"").trim();
  const match=value.match(/^([A-Za-z0-9_.-]+[.]html)(?:[?][^#\\s]*)?$/);
  return match&&pushPages.has(match[1])?pushBaseUrl+value:pushBaseUrl+"student-home.html";
}
async function pushAllowed(uid,type){
  const category=String(type||"");
  if(!pushTypes.has(category))return false;
  const snapshot=await db.doc("push_preferences/"+uid).get();
  if(!snapshot.exists)return true;
  const data=snapshot.data()||{};
  return data.enabled!==false&&data[category]!==false;
}
async function nativePushSessionAllowed(uid,data){
  if(!nativePilot.nativePushDeliveryEnabled()||!nativePilot.nativePushAccountAllowed(uid,data.platform))return false;
  // Check live account and current admission from server-stored provenance.
  // This trusted fan-out check does not consume anonymous sign-in quotas.
  const person=await getAuth().getUser(uid);
  const original=data.passwordAt??data.authEpoch;
  const revokedAfter=Date.parse(person.tokensValidAfterTime||"")||0;
  if(person.uid!==uid||person.disabled||person.emailVerified!==true||!person.email||
     typeof data.authEmail!=="string"||person.email.toLowerCase()!==data.authEmail.toLowerCase()||
     !Number.isSafeInteger(original)||original<=0||original>data.authEpoch||
     (revokedAfter>0&&revokedAfter>=original*1000))return false;
  if(data.resumeId){
    const claim=await nativeDeviceResume.validateClaim({auth:{uid,token:{adminerva_native_resume_id:data.resumeId,adminerva_native_password_at:data.passwordAt}}});
    if(claim.state!=="valid")return false;
  }
  if(data.passwordAt!=null){
    if(data.platform!=="android"||!nativePilot.passwordEnabled()||!person.providerData?.some(row=>row.providerId==="password"))return false;
    return await nativePilot.passwordAccountAllowed(uid,{auth:{uid,token:{email:person.email,email_verified:true}}})===true;
  }
  return nativePilot.enabled()&&nativePilot.clientKindEnabled(data.platform)&&await nativePilot.nativeAccountAllowed(uid,data.platform)===true;
}
async function pushToUser(uid,item){
  if(!uid||item.push!==true||!await pushAllowed(uid,item.type))return false;
  if(await demoNotificationRestricted(uid))return false;
  const devices=await db.collection("push_devices").where("ownerUid","==",uid).limit(12).get();
  if(devices.empty)return false;
  let sent=0;
  await Promise.all(devices.docs.map(async device=>{
    const data=device.data();
    const browser=browserPushEligible(data,uid),native=nativePushEligible(data,uid);
    if(!browser&&!native)return;
    const token=data.token;
    try{
      if(native){
        if(!await nativePushSessionAllowed(uid,data))return;
        // Never send the browser alert envelope to a native registration.
        await messaging.send({...nativeInboxSignal(data.platform),token});
        sent++;return;
      }
      await messaging.send({
        token,
        data:{
          adminervaKind:"alert",
          title:String(item.title||"Adminerva").slice(0,160),
          body:String(item.body||"").slice(0,300),
          target:pushTarget(item.target),
          type:String(item.type||"notice").slice(0,32),
          sourceId:String(item.sourceId||"").slice(0,150),
          tag:"adminerva-"+String(item.type||"notice")+"-"+cleanId(item.sourceId||"event")
        },
        webpush:{headers:{TTL:"86400",Urgency:"high"}}
      });
      sent++;
    }catch(error){
      if(["messaging/registration-token-not-registered","messaging/invalid-registration-token"].includes(error.code)){
        await device.ref.delete().catch(()=>{});
        return;
      }
      console.warn("Push delivery failed",{uid,code:error.code||"unknown"});
    }
  }));
  return sent>0;
}
async function notify(uid,id,item){
  if(!uid)return;
  if(await demoNotificationRestricted(uid))return;
  const ref=db.doc("notifications/"+uid+"/items/"+cleanId(id));
  let created=false;
  try{
    await ref.create({
      title:String(item.title||"Notification").slice(0,160),
      body:String(item.body||"").slice(0,300),type:item.type,
      sourceId:item.sourceId||null,target:item.target||"issues.html",
      ...(item.reportCategory?{reportCategory:item.reportCategory}:{}),
      ...(item.reportAudience?{reportAudience:item.reportAudience}:{}),
      createdAt:FieldValue.serverTimestamp(),readAt:null
    });
    created=true;
  }catch(error){if(error.code!==6&&error.code!=="already-exists")throw error}
  if(created)await pushToUser(uid,item).catch(error=>console.warn("Push fan-out skipped",{uid,code:error.code||"unknown"}));
}
async function notifyMany(uids,id,payload){
  await Promise.all([...new Set(uids.filter(Boolean))].map(uid=>notify(uid,id,payload)));
}
exports.releaseAnnouncement=onCall(callOptions,async request=>{
  const uid=request.auth?.uid;
  if(!await isAdministratorRequest(request))throw new HttpsError("permission-denied","Administrator access is required.");
  const version=String(request.data?.version||"").trim(),title=String(request.data?.title||"").trim(),summary=String(request.data?.summary||"").trim();
  if(!/^\d+\.\d+\.\d+$/.test(version)||title.length<4||title.length>120||summary.length<10||summary.length>300)
    throw new HttpsError("invalid-argument","Provide a valid published release version, title and summary.");
  // An announcement is claimed once per release. A retry must not send a second blast.
  const announcement=db.doc("system_private/release_announcement_"+version.replace(/[^0-9.]/g,""));
  try {
    await announcement.create({version,title,summary,requestedBy:uid,requestedAt:FieldValue.serverTimestamp(),status:"sending"});
  } catch(error) {
    if(error.code===6||error.code==="already-exists")throw new HttpsError("already-exists","This release announcement was already requested. Duplicate delivery was prevented.");
    throw error;
  }
  const devices=await db.collection("push_devices").where("enabled","==",true).get();
  const recipients=[...new Set(devices.docs.map(record=>record.data()).filter(data=>browserPushEligible(data,data?.ownerUid)).map(data=>data.ownerUid))];
  const item={type:"release",push:true,title:"Adminerva update · "+title,body:summary,sourceId:version,target:"patch-notes.html?version="+encodeURIComponent(version)};
  const results=await Promise.all(recipients.map(recipient=>pushToUser(recipient,item).catch(error=>{console.warn("Release push skipped",{recipient,code:error.code||"unknown"});return false;})));
  const delivered=results.filter(Boolean).length;
  await announcement.update({status:"completed",recipients:recipients.length,delivered,completedAt:FieldValue.serverTimestamp()});
  return {recipients:recipients.length,delivered};
});
async function evidenceLabels(item){
  const [student,assessment]=await Promise.all([
    item?.studentId?db.doc("students/"+item.studentId).get():Promise.resolve(null),
    item?.assessmentId?db.doc("assessments/"+item.assessmentId).get():Promise.resolve(null)
  ]);
  return {
    studentName:student?.exists?String(student.data()?.name||"Student"):"Student",
    assessmentTitle:assessment?.exists?String(assessment.data()?.title||"Assessment"):"Assessment"
  };
}
exports.issueOpened=onDocumentCreated("issues/{issueId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const data=event.data?.data();if(!data)return;
  await notifyMany(await audienceIds(data),"report_new_"+event.params.issueId,{
    type:"issue",push:true,title:"New issue report",body:data.title||"Untitled report",
    sourceId:event.params.issueId,target:"issues.html?issue="+event.params.issueId,
    reportCategory:data.category,reportAudience:reportAudience(data)
  });
});
exports.issueStatusUpdated=onDocumentUpdated("issues/{issueId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const old=event.data?.before.data(),now=event.data?.after.data();
  if(!old||!now||old.status===now.status&&old.priority===now.priority)return;
  const uid=now.reporterUid||await byEmail(now.reporterEmail);
  await notify(uid,"report_update_"+event.id,{
    type:"issue",push:true,title:"Your report was updated",
    body:(now.title||"Issue")+" · "+(now.status||"Open"),
    sourceId:event.params.issueId,target:"issues.html?issue="+event.params.issueId,
    reportCategory:now.category,reportAudience:reportAudience(now)
  });
});
exports.issueCommentAdded=onDocumentCreated("issues/{issueId}/comments/{commentId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const comment=event.data?.data();if(!comment)return;
  const issue=await db.doc("issues/"+event.params.issueId).get();if(!issue.exists)return;
  const item=issue.data(),reporter=item.reporterUid||await byEmail(item.reporterEmail);
  const actor=comment.authorUid||await byEmail(comment.authorEmail);
  const recipients=(await audienceIds(item)).concat([reporter]).filter(uid=>uid&&uid!==actor);
  await notifyMany(recipients,"report_comment_"+event.params.commentId,{
    type:"issue",push:true,title:"New comment on a report",
    body:item.title||"Support report",sourceId:event.params.issueId,
    target:"issues.html?issue="+event.params.issueId,
    reportCategory:item.category,reportAudience:reportAudience(item)
  });
});
// A reclaim never changes Git's recorded author. Administrators receive a
// private review alert; overlapping claims on the same SHA are flagged once.
exports.commitReclaimRequested=onDocumentCreated("commit_reclaims/{claimId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const claim=event.data?.data();if(!claim||claim.status!=="pending")return;
  const adminId=await byEmail(staffEmails[0]);
  if(!adminId)return;
  await notify(adminId,"reclaim_request_"+event.params.claimId,{
    type:"reclaim",title:"Commit reclaim requires verification",
    body:"Review an attribution correction for a student Git commit.",
    sourceId:event.params.claimId,target:"assessment-evidence-review.html?student="+
      encodeURIComponent(claim.studentId)+"&assessment="+encodeURIComponent(claim.assessmentId)
  });
  const claims=await db.collection("commit_reclaims").where("sha","==",claim.sha).get();
  const relevant=claims.docs.filter(d=>{
    const x=d.data();return x.repository===claim.repository&&
      ["pending","approved","shared"].includes(x.status);
  });
  // The Git-detected author is a provisional first attribution. If another
  // linked student currently uses that login, a new reclaim is potentially
  // disputed even when the detected author did not file an explicit claim.
  const detectedLogin=String(claim.detectedAuthorLogin||"").replace(/^@/,"").trim();
  let possibleOriginalStudents=[];
  if(detectedLogin&&/^[A-Za-z0-9-]{1,39}$/.test(detectedLogin)){
    const matches=await db.collection("students").where("githubUsername","==",detectedLogin)
      .limit(10).get();
    const canonical=value=>{
      let normalized=String(value||"").toLowerCase().trim();
      if(normalized.endsWith("/"))normalized=normalized.slice(0,-1);
      if(normalized.endsWith(".git"))normalized=normalized.slice(0,-4);
      return normalized;
    };
    possibleOriginalStudents=matches.docs.filter(d=>d.id!==claim.studentId&&
      canonical(d.data().repoUrl)===canonical(claim.repository)).map(d=>d.id);
  }
  if(relevant.length<2&&!possibleOriginalStudents.length)return;
  await db.doc("commit_claim_conflicts/"+claim.sha).set({
    sha:claim.sha,repository:claim.repository,
    claimIds:relevant.map(d=>d.id),claimCount:relevant.length,
    detectedAuthorLogin:detectedLogin,
    possibleOriginalStudentIds:possibleOriginalStudents,
    updatedAt:FieldValue.serverTimestamp()
  },{merge:true});
  await notify(adminId,"reclaim_conflict_"+claim.sha,{
    type:"reclaim",title:"Commit attribution dispute",
    body:"A reclaim overlaps another request or challenges a student linked to the detected Git author. Verify attribution before crediting.",
    sourceId:claim.sha,target:"assessment-evidence-review.html?student="+
      encodeURIComponent(claim.studentId)+"&assessment="+encodeURIComponent(claim.assessmentId)
  });
});

// V2 evidence receipts are distinct from legacy submission receipts.
exports.assessmentEvidenceSubmitted=onDocumentCreated("assessment_evidence/{evidenceId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const item=event.data?.data();
  if(!item||item.status!=="submitted"||item.source==="teacher_discovered")return;
  const labels=await evidenceLabels(item);
  await notifyMany(await teacherIds(item.section),"evidence_new_"+event.params.evidenceId,{
    type:"submission",push:true,title:"Evidence submitted — "+labels.studentName,
    body:labels.assessmentTitle+" · Selected commits are ready for checkpoint verification.",
    sourceId:event.params.evidenceId,target:"submissions.html"
  });
});
exports.assessmentEvidenceUpdated=onDocumentUpdated("assessment_evidence/{evidenceId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const before=event.data?.before.data(),after=event.data?.after.data();
  if(!before||!after)return;
  if(before.status!=="reopened"&&after.status==="reopened"){
    if(!after.studentId)return;
    const revision=Number(after.revision||0),priorRevision=Number(before.revision||0);
    const reason=String(after.reopenReason||"").trim();
    const reopenedAt=after.reopenedAt?.toMillis?.()||0;
    const previousReopenedAt=before.reopenedAt?.toMillis?.()||0;
    const audit=revision>0
      ?await db.doc("assessment_evidence/"+event.params.evidenceId+"/revisions/"+String(revision)).get()
      :null;
    const auditData=audit?.exists?audit.data():null;
    const explicitReopen=revision===priorRevision+1&&reason.length>=15&&
      typeof after.reopenedBy==="string"&&after.reopenedBy.length>0&&
      reopenedAt>0&&reopenedAt!==previousReopenedAt&&
      auditData?.actorUid===after.reopenedBy&&String(auditData?.reason||"").trim()===reason&&
      auditData?.before?.status===before.status&&auditData?.after?.status==="reopened";
    if(!explicitReopen){
      console.warn("Suppressed unaudited evidence reopen notification",{
        evidenceId:event.params.evidenceId,beforeStatus:before.status,revision
      });
      return;
    }
    const [student,assessment]=await Promise.all([
      db.doc("students/"+after.studentId).get(),
      after.assessmentId?db.doc("assessments/"+after.assessmentId).get():Promise.resolve(null)
    ]);
    if(!student.exists)return;
    const uid=await byEmail(student.data().email);
    const assessmentTitle=assessment?.exists?(assessment.data().title||"Assessment"):"Assessment";
    await notify(uid,"evidence_reopened_"+event.params.evidenceId+"_"+String(revision),{
      type:"submission",push:true,title:"Submission returned — changes required",
      body:(assessmentTitle+" · "+reason+" Update your evidence and resubmit.").slice(0,300),
      sourceId:event.params.evidenceId,target:"student-assessments.html"
    });
  }else if(before.status!=="approved"&&after.status==="approved"){
    if(!after.studentId)return;
    const student=await db.doc("students/"+after.studentId).get();
    if(!student.exists)return;
    const uid=await byEmail(student.data().email);
    await notify(uid,"evidence_review_"+event.id,{
      type:"submission",title:"Assessment checkpoint approved",
      body:"Your selected project revision has been verified. Grade publication is separate.",
      sourceId:event.params.evidenceId,target:"student-assessments.html"
    });
  }else if(after.status==="submitted"&&
    (before.status!=="submitted"||before.submittedAt?.toMillis?.()!==after.submittedAt?.toMillis?.())){
    const labels=await evidenceLabels(after);
    await notifyMany(await teacherIds(after.section),"evidence_resubmitted_"+event.id,{
      type:"submission",push:true,title:"Evidence updated — "+labels.studentName,
      body:labels.assessmentTitle+" · A new revision was submitted for review.",
      sourceId:event.params.evidenceId,target:"submissions.html"
    });
  }
});

exports.submissionReceived=onDocumentCreated("student_submissions/{submissionId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const item=event.data?.data();if(!item)return;
  await notifyMany(await teacherIds(item.section),"submission_"+event.params.submissionId,{
    type:"submission",push:true,title:"Work submitted — "+(item.studentName||"Student"),
    body:(item.assessmentTitle||"Assessment")+(item.section?" · "+item.section:""),
    sourceId:event.params.submissionId,target:"submissions.html"
  });
});
exports.gradePublished=onDocumentUpdated("student_grades/{gradeId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const old=event.data?.before.data(),now=event.data?.after.data();
  if(!old||!now||old.published===now.published||!now.studentId)return;
  const student=await db.doc("students/"+now.studentId).get();if(!student.exists)return;
  const uid=await byEmail(student.data().email);
  const published=now.published===true;
  await notify(uid,(published?"grade_published_":"grade_unpublished_")+event.id,{
    type:"grade",push:true,
    title:published?"A reviewed grade is available":"A published grade was withdrawn for revision",
    body:published
      ?"Open your assessments to read the published feedback."
      :"Your teacher unpublished this grade while it is being revised. It will appear again after publication.",
    sourceId:event.params.gradeId,target:"student-assessments.html"
  });
});
function assessmentSections(data){
  return [...new Set([
    ...(Array.isArray(data?.deployments)?data.deployments.map(item=>item?.section):[]),
    ...(Array.isArray(data?.targetSections)?data.targetSections:[])
  ].filter(Boolean))];
}
exports.assessmentAssigned=onDocumentUpdated("assessments/{assessmentId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const old=event.data?.before.data(),now=event.data?.after.data();
  if(!old||!now)return;
  const previous=new Set(assessmentSections(old));
  const added=assessmentSections(now).filter(section=>!previous.has(section));
  for(const section of added){
    const students=await db.collection("students").where("section","==",section).get();
    const uids=await Promise.all(students.docs.map(d=>byEmail(d.data().email)));
    await notifyMany(uids,"assignment_"+cleanId(event.id)+"_"+cleanId(event.params.assessmentId)+"_"+cleanId(section),{
      type:"assessment",push:true,title:"New assessment assigned",
      body:now.title||"New assessment",sourceId:event.params.assessmentId,
      target:"student-assessments.html"
    });
  }
});

exports.gradingNeedsReview=onDocumentCreated("grading_alerts/{alertId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const item=event.data?.data();if(!item)return;
  await notifyMany(await teacherIds(item.section),"grading_"+event.params.alertId,{
    type:"grading",push:true,title:"Grading requires attention",
    body:(item.repository||"Repository")+" · "+(item.message||"Check failed"),
    sourceId:event.params.alertId,target:"repofetch.html"
  });
});

// Cover blueprints deployed at creation time, including older targetSections.
exports.assessmentCreated=onDocumentCreated("assessments/{assessmentId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const data=event.data?.data();if(!data)return;
  const sections=assessmentSections(data);
  for(const section of sections){
    const students=await db.collection("students").where("section","==",section).get();
    const uids=await Promise.all(students.docs.map(d=>byEmail(d.data().email)));
    await notifyMany(uids,"assignment_"+cleanId(event.id)+"_"+cleanId(event.params.assessmentId)+"_"+cleanId(section),{
      type:"assessment",push:true,title:"New assessment assigned",
      body:data.title||"New assessment",sourceId:event.params.assessmentId,
      target:"student-assessments.html"
    });
  }
});
// A small number of older workflows can create a grade already published.
exports.gradeCreatedPublished=onDocumentCreated("student_grades/{gradeId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const grade=event.data?.data();
  if(!grade||grade.published!==true||!grade.studentId)return;
  const student=await db.doc("students/"+grade.studentId).get();
  if(!student.exists)return;
  const uid=await byEmail(student.data().email);
  await notify(uid,"grade_created_"+event.params.gradeId,{
    type:"grade",push:true,title:"A reviewed grade is available",
    body:"Open your assessments to read published feedback.",
    sourceId:event.params.gradeId,target:"student-assessments.html"
  });
});
// Notify only when an already-published grade is actually corrected.
exports.gradeCorrection=onDocumentUpdated("student_grades/{gradeId}",async event=>{
  if(!(await legacyMcsCompatibilityAllowed()))return;
  const before=event.data?.before.data(),after=event.data?.after.data();
  if(!before||!after||before.published!==true||after.published!==true)return;
  if(before.score===after.score && before.feedback===after.feedback)return;
  const student=await db.doc("students/"+after.studentId).get();
  if(!student.exists)return;
  const uid=await byEmail(student.data().email);
  await notify(uid,"grade_correction_"+event.id,{
    type:"grade",push:true,title:"Your published grade was updated",
    body:"Open Assessments to see the latest score and feedback.",
    sourceId:event.params.gradeId,target:"student-assessments.html"
  });
});

/** P0 Studio: authenticated same-Judge0 relay for browser transport failures.
 * No academic record or source is stored here; existing exam/UI gates remain. */
const {compilerPayload,runCompiler,CompilerRelayError}=require("./studio-compiler-relay.js");
exports.schoolStudioCompilerRelay=onCall({...callOptions,maxInstances:6,concurrency:12,timeoutSeconds:50},async request=>{
  let ctx;
  try{ctx=await getSchoolContext({db,request,schoolId:request.data?.schoolId,roles:["student","teacher"]});}
  catch(error){throw new HttpsError(["unauthenticated","invalid-argument","permission-denied"].includes(error.code)?error.code:"unavailable","Verified school access is required for fallback execution.");}
  if(ctx.platformOverride)throw new HttpsError("permission-denied","Fallback execution requires a real school membership.");
  let payload;
  try{payload=compilerPayload(request.data?.payload);}
  catch(error){throw new HttpsError(error.code||"invalid-argument",error.message);}
  const {createHash,randomUUID}=require("node:crypto");
  const key=createHash("sha256").update(JSON.stringify([ctx.schoolId,ctx.uid])).digest("hex");
  const ref=db.doc("system_private/studio_compiler_relay_"+key),lease=randomUUID();
  const now=Date.now();
  await db.runTransaction(async tx=>{
    const snap=await tx.get(ref),prior=snap.data()||{};
    const recent=Array.isArray(prior.starts)?prior.starts.filter(t=>Number.isFinite(t)&&t>now-60000):[];
    if(Number(prior.leaseUntil)>now)throw new HttpsError("resource-exhausted","A previous compiler request is still finishing. Retry Run shortly.");
    if(recent.length>=10)throw new HttpsError("resource-exhausted","Compiler fallback limit reached. Retry Run shortly.");
    tx.set(ref,{lease,leaseUntil:now+50000,starts:[...recent,now]});
  });
  try{return await runCompiler(payload);}
  catch(error){
    if(error instanceof CompilerRelayError)throw new HttpsError(error.code,error.message);
    throw new HttpsError("unavailable","The compiler is temporarily unreachable. Retry Run shortly.");
  }finally{
    // A late completion must not unlock a newer lease. Expiry recovers failed cleanup.
    try{await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(snap.data()?.lease===lease)tx.update(ref,{leaseUntil:0});
    });}catch{console.warn("Studio compiler lease cleanup unavailable");}
  }
});
