"use strict";
/** Read-only exam context. No policy activation, collection, device access or grade writes. */
const {TenantAccessError}=require("./tenant-access.js");
const {checkId,rowKey}=require("./school-academics.js");
const deny=()=>{throw new TenantAccessError("permission-denied","Your verified access to this examination is not active.");};
const exists=(snapshot,predicate)=>snapshot.exists&&predicate(snapshot.data());
const activeSchoolRecord=(data,schoolId)=>data.schoolId===schoolId&&data.status==="active";
function createExamIntegrityStatusService({db,serverTimestamp=()=>require("firebase-admin/firestore").FieldValue.serverTimestamp()}){
 return async ({ctx,input})=>{
  const taskId=checkId(input.taskId,"Assessment task",128);
  const offeringId=checkId(input.offeringId,"Course offering",330);
  const role=input.examRole;
  const prepare=input.action==="exam_integrity_prepare_notice";
  if(prepare&&role!=="teacher")deny();
  if(!["student","teacher"].includes(role))
   throw new TenantAccessError("invalid-argument","Choose an examination role.");
  const {schoolId,uid}=ctx,prefix="schools/"+schoolId+"/";
  return db.runTransaction(async tx=>{
   const read=path=>tx.get(db.doc(path));
   const [school,member,task,offering]=await Promise.all([
    read("platform_schools/"+schoolId),read(prefix+"memberships/"+uid),
    read(prefix+"assessments/"+taskId),read(prefix+"course_offerings/"+offeringId)
   ]);
   // Explicit membership and assignment are required even for platform admins.
   // The outer verified context alone may contain synthetic override roles.
   if(!exists(school,data=>["active","pilot"].includes(data.state))||
      !exists(member,data=>activeSchoolRecord(data,schoolId)&&Array.isArray(data.roles)&&data.roles.includes(role))||
      !exists(task,data=>data.schoolId===schoolId&&data.offeringId===offeringId&&
        data.submissionSource==="studio"&&data.manualOpenRequired===true&&
        data.published===true&&(data.lifecycle||"active")==="active")||
      !exists(offering,data=>activeSchoolRecord(data,schoolId)))deny();
   const data=task.data();
   if(role==="teacher"){
    if((data.reviewerUid||data.ownerUid)!==uid)deny();
    const grant=await read(prefix+"staff_assignments/"+rowKey(uid,offeringId));
    if(!exists(grant,row=>activeSchoolRecord(row,schoolId)&&row.teacherUid===uid&&row.offeringId===offeringId))deny();
   }else{
    const personId=member.data().personId;
    try{checkId(personId,"Student person",128);}catch{deny();}
    const [person,enrollment]=await Promise.all([
     read(prefix+"people/"+personId),read(prefix+"enrollments/"+rowKey(personId,offeringId))
    ]);
    if(!exists(person,row=>activeSchoolRecord(row,schoolId)&&row.kind==="student"&&row.authUid===uid)||
       !exists(enrollment,row=>activeSchoolRecord(row,schoolId)&&row.personId===personId&&row.offeringId===offeringId))deny();
   }
   const sessionEpoch=Number.isSafeInteger(data.manualSessionEpoch)&&data.manualSessionEpoch>0?
    data.manualSessionEpoch:0;
   const open=data.manualAccessState==="open"&&sessionEpoch>0;
   const result={
    session:{schoolId,offeringId,taskId,sessionEpoch,open},
    policy:{schoolId,offeringId,taskId,sessionEpoch,enabled:false},
    monitoringActive:false,companionAvailable:false,studioBlocked:false,
    reason:open?"policy-not-enabled":"no-open-exam"
   };
   if(role!=="teacher")return result;
   // Draft notice snapshots are for teachers only; never publish unapproved text to students.
   const targetEpoch=open?sessionEpoch:sessionEpoch+1;
   if(!Number.isSafeInteger(targetEpoch)||targetEpoch<1)throw new TenantAccessError("failed-precondition","Invalid examination session epoch.");
   const assessmentRevision=data.revision||1;
   const draftRef=db.doc(prefix+"exam_integrity_config/policy_draft");
   const snapshotRef=db.doc(prefix+"exam_integrity_preparations/"+taskId+"/sessions/"+targetEpoch);
   const [draftSnap,frozenSnap]=await Promise.all([tx.get(draftRef),tx.get(snapshotRef)]);
   const draft=draftSnap.exists?draftSnap.data():null;
   const frozen=frozenSnap.exists?frozenSnap.data():null;
   const validDraft=draft&&draft.schoolId===schoolId&&draft.status==="draft"&&draft.enabled===false&&Number.isSafeInteger(draft.revision)&&draft.revision>0&&validNotice(draft);
   if(frozen&&(!validNotice(frozen)||frozen.schoolId!==schoolId||frozen.offeringId!==offeringId||frozen.taskId!==taskId||frozen.sessionEpoch!==targetEpoch||frozen.enabled!==false||frozen.status!=="prepared_draft"||!Number.isSafeInteger(frozen.draftRevision)||frozen.draftRevision<1))
    throw new TenantAccessError("failed-precondition","The prepared draft requires reconciliation.");
   const view=row=>row?{notice:row.notice,retentionDays:row.retentionDays,draftRevision:row.draftRevision||row.revision}:null;
   const preparation={targetEpoch,assessmentRevision,prepared:view(frozen),candidate:!open&&!frozen&&validDraft?view(draft):null,canPrepare:!open&&!frozen&&Boolean(validDraft)};
   if(!prepare)return {...result,preparation};
   if(open||frozen||!validDraft||input.expectedSessionEpoch!==targetEpoch||input.expectedAssessmentRevision!==assessmentRevision||input.expectedDraftRevision!==draft.revision||input.enabled!==undefined&&input.enabled!==false)
    throw new TenantAccessError("failed-precondition","The examination or school policy draft changed, or this session already has a prepared draft. Refresh readiness.");
   const row={schoolId,offeringId,taskId,sessionEpoch:targetEpoch,draftRevision:draft.revision,notice:draft.notice,retentionDays:draft.retentionDays,status:"prepared_draft",enabled:false,preparedByUid:uid,preparedAt:serverTimestamp()};
   tx.create(snapshotRef,row);
   tx.create(db.collection(prefix+"assessment_audit").doc(),{schoolId,offeringId,taskId,actorUid:uid,action:"exam_notice_draft_prepared",sessionEpoch:targetEpoch,draftRevision:draft.revision,createdAt:serverTimestamp()});
   return {...result,preparation:{...preparation,prepared:view(row),candidate:null,canPrepare:false}};
  });
 };
}

/** Institutional draft only: not a monitoring policy or evidence of consent. */
function validateExamPolicyDraft(input){
 const notice=typeof input.notice==="string"?input.notice.trim():"";
 if(!notice||notice.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(notice)||
    !Number.isSafeInteger(input.retentionDays)||input.retentionDays<1||input.retentionDays>30||
    input.enabled!==undefined&&input.enabled!==false)
  throw new TenantAccessError("invalid-argument","Provide a draft notice and proposed retention of 1–30 days. Monitoring must remain disabled.");
 return {notice,retentionDays:input.retentionDays,status:"draft",enabled:false};
}
function validNotice(row){try{validateExamPolicyDraft(row);return true;}catch{return false;}}
function createExamPolicyDraftService({db,serverTimestamp=()=>require("firebase-admin/firestore").FieldValue.serverTimestamp()}){
 return async ({ctx,input})=>{
  const {schoolId,uid}=ctx,prefix="schools/"+schoolId+"/";
  if(!["exam_policy_draft_get","exam_policy_draft_save"].includes(input.action))
   throw new TenantAccessError("invalid-argument","Unsupported policy action.");
  const saving=input.action==="exam_policy_draft_save";
  const ref=db.doc(prefix+"exam_integrity_config/policy_draft");
  return db.runTransaction(async tx=>{
   const [school,member,current]=await Promise.all([
    tx.get(db.doc("platform_schools/"+schoolId)),tx.get(db.doc(prefix+"memberships/"+uid)),tx.get(ref)
   ]);
   if(!exists(school,row=>["active","pilot"].includes(row.state))||
      !exists(member,row=>activeSchoolRecord(row,schoolId)&&Array.isArray(row.roles)&&row.roles.includes("school_admin")))deny();
   const previous=current.exists?current.data():null;
   if(previous&&(previous.schoolId!==schoolId||previous.status!=="draft"||previous.enabled!==false||
      !Number.isSafeInteger(previous.revision)||previous.revision<1))
    throw new TenantAccessError("failed-precondition","The policy draft requires administrative reconciliation.");
   const revision=previous?.revision||0;
   const view=row=>({schoolId,revision:row?.revision||0,notice:row?.notice||"",
     retentionDays:row?.retentionDays||7,status:"draft",enabled:false,monitoringActive:false});
   if(!saving)return view(previous);
   if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==revision)
    throw new TenantAccessError("failed-precondition","The policy draft changed. Reload before saving.");
   const draft=validateExamPolicyDraft(input);
   const row={...draft,schoolId,revision:revision+1,updatedByUid:uid,updatedAt:serverTimestamp()};
   tx.set(ref,row);
   tx.create(db.collection(prefix+"directory_audit").doc(),{schoolId,actorUid:uid,
    action:"exam_policy_draft_saved",revision:row.revision,createdAt:serverTimestamp()});
   return view(row);
  });
 };
}

module.exports={createExamIntegrityStatusService,createExamPolicyDraftService,validateExamPolicyDraft};
