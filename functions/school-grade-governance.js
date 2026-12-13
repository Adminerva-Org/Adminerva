"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const {FieldValue}=require("firebase-admin/firestore");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
function subjectPolicyRef(db,prefix,subjectId,termId){
  if(!id(subjectId)||!id(termId))deny("invalid-argument","Choose an exact subject and academic period.");
  return db.doc(prefix+"subjects/"+subjectId+"/grading_policy_periods/"+termId);
}
function subjectPolicyMatches(row,{schoolId,subjectId,termId,yearId}){
  return row?.schoolId===schoolId&&row.subjectId===subjectId&&row.termId===termId&&row.yearId===yearId&&row.revision===1&&id(row.schemeId)&&positive(row.schemeRevision)&&typeof row.schemeName==="string"&&row.schemeName.length>0&&row.settings&&Array.isArray(row.settings.categoryWeights);
}
function validatePinnedSettings(raw,cleanSettings){
  if(!raw||!["raw_weighted","deped_60_100"].includes(raw.gradeComputation)||!Array.isArray(raw.categoryWeights)||!raw.categoryWeights.length||
    raw.categoryWeights.some(x=>typeof x?.weight!=="number"||!Number.isFinite(x.weight)||x.weight<0||x.weight>100||Math.abs(x.weight*1000-Math.round(x.weight*1000))>1e-7)||
    raw.categoryWeights.reduce((sum,x)=>sum+Math.round(x.weight*1000),0)!==100000)
    deny("failed-precondition","Assigned grading policy must have a supported computation and weights totaling exactly 100%.");
  const settings=cleanSettings(raw);
  return {categoryWeights:settings.categoryWeights,gradeComputation:settings.gradeComputation};
}
async function readSubjectPolicy({db,tx=null,prefix,schoolId,offering,cleanSettings}){
  if(!id(offering?.subjectId)||!id(offering?.termId)||!id(offering?.yearId))return null;
  const ref=subjectPolicyRef(db,prefix,offering.subjectId,offering.termId);
  const doc=tx?await tx.get(ref):await ref.get();
  if(!doc.exists)return null;
  const row=doc.data();
  if(!subjectPolicyMatches(row,{schoolId,subjectId:offering.subjectId,termId:offering.termId,yearId:offering.yearId}))
    deny("data-loss","Subject grading policy assignment requires reconciliation.");
  const settings=validatePinnedSettings(row.settings,cleanSettings);
  return {settings:{...settings,appliedSchemeId:row.schemeId,appliedSchemeRevision:row.schemeRevision,appliedSchemeName:row.schemeName},
    policy:{schemeId:row.schemeId,name:row.schemeName,revision:row.schemeRevision,subjectAssignmentRevision:row.revision,subjectId:row.subjectId,termId:row.termId,applicability:{subjectId:row.subjectId,programId:null,sectionId:null,periodTypes:[]}}};
}
function policyImpact({offerings,settings,schemeId,schemeRevision,settingsCoreKey}){
  let finalized=0,blocked=0,changed=0;
  const rows=offerings.map(({offeringId,current,head})=>{
    const equivalent=settingsCoreKey(current.settings)===settingsCoreKey(settings)&&current.settings.appliedSchemeId===schemeId&&current.settings.appliedSchemeRevision===schemeRevision;
    if(!equivalent)changed++;
    if(head)finalized++;
    const protectedRevision=Boolean(head),compatible=!head||(equivalent&&head.appliedSchemeId===schemeId&&head.appliedSchemeRevision===schemeRevision&&settingsCoreKey(head)===settingsCoreKey(settings));
    if(!compatible)blocked++;
    return {offeringId,equivalent,finalized:protectedRevision,compatible,existingSchemeId:current.settings.appliedSchemeId||null,existingSchemeRevision:current.settings.appliedSchemeRevision||null,finalizationRevision:head?.revision||null};
  });
  return {offeringCount:rows.length,finalizedCount:finalized,changedCount:changed,blockedCount:blocked,rows};
}
async function subjectPolicyOperation({db,ctx,prefix,input,cleanSettings,resolveSchoolGradingPolicy,settingsCoreKey}){
  if(ctx.platformOverride)deny("permission-denied","Actual school administration authority is required.");
  const {subjectId,termId}=input,ref=subjectPolicyRef(db,prefix,subjectId,termId);
  return db.runTransaction(async tx=>{
    const [school,memberDoc,subject,term,prior]=await Promise.all([
      tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid)),tx.get(db.doc(prefix+"subjects/"+subjectId)),tx.get(db.doc(prefix+"terms/"+termId)),tx.get(ref)]);
    const member=memberDoc.data(),period=term.data();
    if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("school_admin")||!id(member.personId))
      deny("permission-denied","Active School Administrator membership required.");
    const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
    if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked staff identity required.");
    if(subject.data()?.schoolId!==ctx.schoolId||subject.data()?.status!=="active"||period?.schoolId!==ctx.schoolId||period.status!=="active"||!id(period.yearId))
      deny("failed-precondition","Subject or academic period is unavailable.");
    const scope={schoolId:ctx.schoolId,subjectId,termId,yearId:period.yearId};
    if(prior.exists&&!subjectPolicyMatches(prior.data(),scope))deny("data-loss","Existing subject assignment requires reconciliation.");
    if(input.action==="get_subject_grading_policy")return {...scope,assignment:prior.exists?prior.data():null};
    const preview=input.action==="preview_subject_grading_policy";
    if((!preview&&input.action!=="assign_subject_grading_policy")||!id(input.schemeId)||!positive(input.expectedSchemeRevision)||(!preview&&(input.expectedRevision!==0||input.confirmReviewed!==true)))
      deny("invalid-argument","Review the subject, period and exact grading scheme revision.");
    if(prior.exists)deny("failed-precondition","This subject and period already have a pinned grading policy. A reviewed amendment workflow is required.");
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if(!preview&&(reason.length<8||reason.length>500))deny("invalid-argument","Document the reason for the subject policy assignment.");
    const scheme=(await tx.get(db.doc(prefix+"grading_schemes/"+input.schemeId))).data();
    if(scheme?.schoolId!==ctx.schoolId||scheme.status!=="active"||scheme.revision!==input.expectedSchemeRevision||typeof scheme.name!=="string"||!scheme.name.trim())
      deny("failed-precondition","The active grading scheme changed or is unavailable.");
    const settings=validatePinnedSettings(scheme.settings,cleanSettings);
    const offerings=await tx.get(db.collection(prefix+"course_offerings").where("termId","==",termId).where("subjectId","==",subjectId).limit(101));
    if(offerings.size>100)deny("resource-exhausted","Review this subject migration in a bounded administrative workflow.");
    const schemeSnapshot=await tx.get(db.collection(prefix+"grading_schemes").limit(51));
    if(schemeSnapshot.size>50)deny("resource-exhausted","School grading policies require pagination.");
    const affected=[];
    for(const doc of offerings.docs){
      const offering=doc.data();
      if(offering.schoolId!==ctx.schoolId||offering.subjectId!==subjectId||offering.termId!==termId||offering.yearId!==period.yearId||offering.programId!==period.programId||!["active","archived"].includes(offering.status))deny("data-loss","Subject class scope requires reconciliation.");
      const head=(await tx.get(db.doc(prefix+"class_record_finalizations/"+doc.id))).data();
      if(head&&(head.schoolId!==ctx.schoolId||head.offeringId!==doc.id||head.subjectId!==subjectId||head.termId!==termId||head.yearId!==period.yearId||!positive(head.revision)))deny("data-loss","Finalized class scope requires reconciliation.");
      const current=await resolveSchoolGradingPolicy({db,tx,prefix,schoolId:ctx.schoolId,offering,periodType:String(period.periodType||"term").trim().toLowerCase(),schemeSnapshot});
      affected.push({offeringId:doc.id,current,head});
    }
    affected.sort((a,b)=>a.offeringId.localeCompare(b.offeringId));
    const impact=policyImpact({offerings:affected,settings,schemeId:input.schemeId,schemeRevision:scheme.revision,settingsCoreKey});
    const impactDigest=require("node:crypto").createHash("sha256").update(JSON.stringify([scope,input.schemeId,scheme.revision,settingsCoreKey(settings),impact,affected.map(x=>[x.offeringId,settingsCoreKey(x.current.settings),x.head?.sourceDigest||null])])).digest("hex");
    if(preview)return {...scope,impact,impactDigest};
    if(input.expectedImpactDigest!==impactDigest)deny("failed-precondition","Subject policy impact changed. Review the current migration preview.");
    if(impact.blockedCount)deny("failed-precondition","This assignment would change a finalized class policy. Preserve historical grades and resolve the affected classes before migration.");
    const now=FieldValue.serverTimestamp();
    const row={...scope,revision:1,schemeId:input.schemeId,schemeRevision:scheme.revision,schemeName:scheme.name,settings,reason,migrationImpact:{offeringCount:impact.offeringCount,finalizedCount:impact.finalizedCount,changedCount:impact.changedCount,impactDigest},assignedByPersonId:member.personId,assignedByUid:ctx.uid,assignedAt:now};
    tx.create(ref,row);
    tx.create(db.collection(prefix+"grading_scheme_audit").doc(),{...row,action:"subject_grading_policy_assigned",actorUid:ctx.uid,createdAt:now});
    return {...scope,assignment:{...row,assignedAt:null}};
  });
}
function submissionFreezeEnabled(policy,env=process.env){
  return policy?.submissionFreezeEnabled===true&&env.ADMINERVA_ENABLE_SUBMISSION_FREEZE==="true";
}
function freezeMatches(head,schoolId,offeringId,submissionId,sourceDigest){
  const lock=head?.submissionFreeze;
  return !!lock&&head.schoolId===schoolId&&head.offeringId===offeringId&&lock.schoolId===schoolId&&lock.offeringId===offeringId&&lock.submissionId===submissionId&&lock.finalizationRevision===head.revision&&lock.sourceDigest===sourceDigest&&head.sourceDigest===sourceDigest&&positive(lock.subjectAssignmentRevision)&&["locked","returned"].includes(lock.state);
}
function assertSubmissionWritable(head,schoolId,offeringId){
  if(!head||!Object.prototype.hasOwnProperty.call(head,"submissionFreeze"))return;
  const lock=head.submissionFreeze;
  if(!lock||!freezeMatches(head,schoolId,offeringId,lock.submissionId,lock.sourceDigest)||typeof lock.submissionId!=="string"||!/^[a-f0-9]{64}$/.test(lock.submissionId))deny("data-loss","Submission freeze requires reconciliation.");
  if(lock.state!=="returned")deny("failed-precondition","Grades are submitted and locked. An authorized return is required before editing scores or layout.");
  if(!positive(lock.returnDecisionRevision)||!id(lock.returnedByPersonId))deny("data-loss","Correction window requires reconciliation.");
}
async function assertOfferingGradeWritable({db,tx,schoolId,offeringId}){
  if(typeof offeringId!=="string"||!/^[A-Za-z0-9_-]{1,330}$/.test(offeringId))deny("invalid-argument","Exact class offering required.");
  const head=(await tx.get(db.doc("schools/"+schoolId+"/class_record_finalizations/"+offeringId))).data();
  if(head&&(head.schoolId!==schoolId||head.offeringId!==offeringId))deny("data-loss","Class Record ownership requires reconciliation.");
  if(head&&Object.prototype.hasOwnProperty.call(head,"officialRecording"))deny("failed-precondition","Official grades are locked. Formal correction is required.");
  assertSubmissionWritable(head,schoolId,offeringId);
}
module.exports={policyImpact,subjectPolicyRef,subjectPolicyMatches,validatePinnedSettings,readSubjectPolicy,subjectPolicyOperation,submissionFreezeEnabled,freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable};
