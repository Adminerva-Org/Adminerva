"use strict";
/** Read-only exam context. No policy activation, collection, device access or grade writes. */
const {TenantAccessError}=require("./tenant-access.js");
const {checkId,rowKey}=require("./school-academics.js");
const deny=()=>{throw new TenantAccessError("permission-denied","Your verified access to this examination is not active.");};
const exists=(snapshot,predicate)=>snapshot.exists&&predicate(snapshot.data());
const activeSchoolRecord=(data,schoolId)=>data.schoolId===schoolId&&data.status==="active";
function createExamIntegrityStatusService({db}){
 return async ({ctx,input})=>{
  const taskId=checkId(input.taskId,"Assessment task",128);
  const offeringId=checkId(input.offeringId,"Course offering",330);
  const role=input.examRole;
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
   return {
    session:{schoolId,offeringId,taskId,sessionEpoch,open},
    policy:{schoolId,offeringId,taskId,sessionEpoch,enabled:false},
    monitoringActive:false,companionAvailable:false,studioBlocked:false,
    reason:open?"policy-not-enabled":"no-open-exam"
   };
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
