"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const {FieldValue}=require("firebase-admin/firestore");
const {readApprovedExactCandidate,digest:exactCandidateDigest}=require("./school-exact-grading-policy.js");
const {canonical}=require("./school-exact-computation-receipt.js");
const {createHash}=require("node:crypto");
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
// New canonical assignments retain immutable revision evidence. Older unmarked
// revision-one assignments remain valid; no automatic historical backfill.
function assignmentSnapshot(row){
  return Object.fromEntries(["schoolId","subjectId","termId","yearId","revision","schemeId","schemeRevision","schemeName","settings","reason","migrationImpact","assignedByPersonId","assignedByUid"].map(k=>[k,row[k]??null]));
}
const assignmentDigest=row=>createHash("sha256").update(JSON.stringify(canonical(assignmentSnapshot(row)))).digest("hex");
async function verifyAssignmentRevision({db,tx=null,ref,row}){
  if(!Object.hasOwn(row,"assignmentDigest"))return;
  const frozenRef=db.doc(ref.path+"/revisions/"+row.revision),frozen=(tx?await tx.get(frozenRef):await frozenRef.get()).data();
  if(!frozen||frozen.assignmentDigest!==row.assignmentDigest||row.assignmentDigest!==assignmentDigest(row)||frozen.assignmentDigest!==assignmentDigest(frozen))deny("data-loss","Subject assignment revision requires reconciliation.");
}
async function readSubjectPolicy({db,tx=null,prefix,schoolId,offering,cleanSettings}){
  if(!id(offering?.subjectId)||!id(offering?.termId)||!id(offering?.yearId))return null;
  const ref=subjectPolicyRef(db,prefix,offering.subjectId,offering.termId);
  const doc=tx?await tx.get(ref):await ref.get();
  if(!doc.exists)return null;
  const row=doc.data();
  if(!subjectPolicyMatches(row,{schoolId,subjectId:offering.subjectId,termId:offering.termId,yearId:offering.yearId}))
    deny("data-loss","Subject grading policy assignment requires reconciliation.");
  await verifyAssignmentRevision({db,tx,ref,row});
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
async function subjectPolicyOperation({db,ctx,prefix,input,cleanSettings,resolveSchoolGradingPolicy,settingsCoreKey,environment=process.env}){
  if(ctx.platformOverride||prefix!=="schools/"+ctx.schoolId+"/")deny("permission-denied","Actual school administration authority is required.");
  const exactStage=input.action==="stage_exact_subject_grading_policy";
  const exactAuthorize=input.action==="authorize_exact_subject_grading_policy";
  const exactPreview=input.action==="preview_exact_subject_grading_policy"||exactStage||exactAuthorize;
  if(exactPreview&&environment.ADMINERVA_ENABLE_EXACT_SCHEME_CANDIDATES!=="true")deny("failed-precondition","Exact policy candidate review is not enabled.");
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
    if(prior.exists)await verifyAssignmentRevision({db,tx,ref,row:prior.data()});
    if(input.action==="get_subject_grading_policy")return {...scope,assignment:prior.exists?prior.data():null};
    const preview=input.action==="preview_subject_grading_policy"||exactPreview;
    if((!preview&&input.action!=="assign_subject_grading_policy")||!id(input.schemeId)||!positive(input.expectedSchemeRevision)||(!preview&&(input.expectedRevision!==0||input.confirmReviewed!==true)))
      deny("invalid-argument","Review the subject, period and exact grading scheme revision.");
    if(prior.exists&&!exactPreview)deny("failed-precondition","This subject and period already have a pinned grading policy. A reviewed amendment workflow is required.");
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if((!preview||exactStage||exactAuthorize)&&(reason.length<8||reason.length>500))deny("invalid-argument","Document the reason for the subject policy assignment.");
    const scheme=(await tx.get(db.doc(prefix+"grading_schemes/"+input.schemeId))).data();
    if(scheme?.schoolId!==ctx.schoolId||scheme.status!=="active"||scheme.revision!==input.expectedSchemeRevision||typeof scheme.name!=="string"||!scheme.name.trim())
      deny("failed-precondition","The active grading scheme changed or is unavailable.");
    const candidate=exactPreview?await readApprovedExactCandidate({db,tx,prefix,schoolId:ctx.schoolId,schemeId:input.schemeId,scheme,expectedCandidateRevision:input.expectedCandidateRevision,expectedCandidateDigest:input.expectedCandidateDigest,cleanSettings}):null;
    if(candidate){
      const applicability=candidate.policy.applicability,periodType=String(period.periodType||"term").trim().toLowerCase();
      if(!id(period.programId)||!applicability||typeof applicability!=="object"||Array.isArray(applicability)||applicability.sectionId||
        (applicability.subjectId&&applicability.subjectId!==subjectId)||(applicability.programId&&applicability.programId!==period.programId)||
        (applicability.periodTypes!==undefined&&(!Array.isArray(applicability.periodTypes)||applicability.periodTypes.length&&!applicability.periodTypes.includes(periodType))))
        deny("failed-precondition","The approved candidate does not cover this entire subject and academic period.");
    }
    const settings=candidate?{categoryWeights:candidate.policy.categoryWeights,gradeComputation:"exact_table_v1",academicTable:candidate.policy.academicTable}:validatePinnedSettings(scheme.settings,cleanSettings);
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
      affected.push({offeringId:doc.id,current,head,status:offering.status});
    }
    affected.sort((a,b)=>a.offeringId.localeCompare(b.offeringId));
    const impact=policyImpact({offerings:affected,settings,schemeId:input.schemeId,schemeRevision:scheme.revision,settingsCoreKey});
    const impactDigest=require("node:crypto").createHash("sha256").update(JSON.stringify([scope,input.schemeId,scheme.revision,settingsCoreKey(settings),impact,affected.map(x=>[x.offeringId,settingsCoreKey(x.current.settings),x.head?.sourceDigest||null])])).digest("hex");
    if(candidate){
      const blockers=[];
      if(prior.exists)blockers.push("existing_pinned_assignment_requires_amendment");
      if(impact.finalizedCount)blockers.push("historical_finalizations_require_reconciliation");
      if(affected.some(x=>x.status==="archived"))blockers.push("archived_classes_require_reconciliation");
      if(!affected.length)blockers.push("no_class_offerings");
      blockers.push("exact_policy_activation_disabled");
      // Review evidence is tied to the canonical subject-period policy, not an alternate active assignment.
      const handoffRef=db.doc(prefix+"subjects/"+subjectId+"/grading_policy_periods/"+termId+"/exact_handoff/current");
      const handoffDoc=await tx.get(handoffRef),handoff=handoffDoc.data();
      if(handoff&&(!positive(handoff.revision)||handoff.state!=="staged_inactive"||Object.keys(scope).some(k=>handoff[k]!==scope[k])))deny("data-loss","Exact policy handoff requires reconciliation.");
      let frozen=null;
      if(handoff){
        frozen=(await tx.get(db.doc(handoffRef.path+"/revisions/"+handoff.revision))).data();
        if(!frozen||frozen.revision!==handoff.revision||frozen.state!==handoff.state||Object.keys(scope).some(k=>frozen[k]!==scope[k])||frozen.impactDigest!==handoff.impactDigest||frozen.candidateDigest!==handoff.candidateDigest||frozen.schemeId!==handoff.schemeId||frozen.candidateRevision!==handoff.candidateRevision||frozen.baseSchemeRevision!==handoff.baseSchemeRevision||frozen.approvalRevision!==handoff.approvalRevision||!frozen.policy||exactCandidateDigest({schoolId:ctx.schoolId,schemeId:frozen.schemeId,baseSchemeRevision:frozen.baseSchemeRevision},frozen.candidateRevision,frozen.policy)!==frozen.candidateDigest)deny("data-loss","Exact policy handoff receipt requires reconciliation.");
      }
      const stageable=!impact.finalizedCount&&!affected.some(x=>x.status==="archived")&&affected.length>0;
      const reviewBasis=[impactDigest,candidate.revision,candidate.approvalRevision,candidate.digest,prior.exists?[prior.data().revision,prior.data().schemeId,prior.data().schemeRevision,settingsCoreKey(prior.data().settings)]:null,affected.map(x=>[x.offeringId,x.status]),blockers];
      const candidateImpactDigest=require("node:crypto").createHash("sha256").update(JSON.stringify([...reviewBasis,handoff?.revision||0])).digest("hex");
      // Compare against the exact basis reviewed before the last staging write.
      const stagedReviewDigest=handoff?require("node:crypto").createHash("sha256").update(JSON.stringify([...reviewBasis,handoff.revision-1])).digest("hex"):null;
      const stagedCurrent=Boolean(handoff&&stageable&&handoff.schemeId===input.schemeId&&handoff.baseSchemeRevision===candidate.baseSchemeRevision&&handoff.candidateRevision===candidate.revision&&handoff.approvalRevision===candidate.approvalRevision&&handoff.candidateDigest===candidate.digest&&handoff.impactDigest===stagedReviewDigest);
      const authorizationRef=handoff?db.doc(handoffRef.path+"/authorizations/"+handoff.revision):null;
      const authorization=authorizationRef?(await tx.get(authorizationRef)).data():null;
      const authorizationBasis=handoff?{...scope,handoffRevision:handoff.revision,schemeId:handoff.schemeId,baseSchemeRevision:handoff.baseSchemeRevision,candidateRevision:handoff.candidateRevision,approvalRevision:handoff.approvalRevision,candidateDigest:handoff.candidateDigest,impactDigest:handoff.impactDigest,priorAssignmentDigest:prior.exists?assignmentDigest(prior.data()):null,proposedAssignmentRevision:(prior.exists?prior.data().revision:0)+1}:null;
      const authorizationDigest=authorizationBasis?createHash("sha256").update(JSON.stringify(canonical(authorizationBasis))).digest("hex"):null;
      const storedAuthorizationValid=authorization&&Object.keys(scope).every(k=>authorization[k]===scope[k])&&["handoffRevision","schemeId","baseSchemeRevision","candidateRevision","approvalRevision","candidateDigest","impactDigest"].every(k=>authorization[k]===authorizationBasis[k])&&positive(authorization.proposedAssignmentRevision)&&id(authorization.authorizedByPersonId)&&authorization.authorizedByPersonId!==frozen.stagedByPersonId&&authorization.state==="authorized_inactive"&&authorization.authorizationDigest===createHash("sha256").update(JSON.stringify(canonical(Object.fromEntries(Object.keys(authorizationBasis).map(k=>[k,authorization[k]]))))).digest("hex");
      if(authorization&&!storedAuthorizationValid)deny("data-loss","Subject authorization requires reconciliation.");
      const authorizedCurrent=Boolean(stagedCurrent&&storedAuthorizationValid&&authorization.authorizationDigest===authorizationDigest&&Object.keys(authorizationBasis).every(k=>authorization[k]===authorizationBasis[k]));
      const canAuthorize=Boolean(stagedCurrent&&!authorization&&id(frozen?.stagedByPersonId)&&frozen.stagedByPersonId!==member.personId);
      if(exactAuthorize){
        if(!canAuthorize||input.confirmReviewed!==true||input.expectedHandoffRevision!==handoff?.revision||input.expectedImpactDigest!==candidateImpactDigest||input.expectedAuthorizationDigest!==authorizationDigest)deny("failed-precondition","A current staged review and independent school administrator authorization are required.");
        const now=FieldValue.serverTimestamp(),record={...authorizationBasis,authorizationDigest,state:"authorized_inactive",authorizedByPersonId:member.personId,authorizedByUid:ctx.uid,reason,authorizedAt:now};
        tx.create(authorizationRef,record);
        tx.create(db.collection(prefix+"grading_scheme_audit").doc(),{...record,action:"exact_subject_policy_authorized_inactive",actorUid:ctx.uid,actorPersonId:member.personId,createdAt:now});
        return {...scope,state:record.state,handoffRevision:handoff.revision,proposedAssignmentRevision:record.proposedAssignmentRevision,assignable:false};
      }
      if(exactStage){
        if(!stageable||input.confirmReviewed!==true||input.expectedHandoffRevision!==(handoff?.revision||0)||input.expectedImpactDigest!==candidateImpactDigest)deny("failed-precondition","Review current impact; finalized, archived or absent classes cannot be staged.");
        const revision=(handoff?.revision||0)+1,now=FieldValue.serverTimestamp();
        const record={...scope,revision,state:"staged_inactive",schemeId:input.schemeId,baseSchemeRevision:candidate.baseSchemeRevision,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,impactDigest:candidateImpactDigest,priorAssignmentRevision:prior.exists?prior.data().revision:null,priorSchemeId:prior.exists?prior.data().schemeId:null,priorSchemeRevision:prior.exists?prior.data().schemeRevision:null,offeringIds:affected.map(x=>x.offeringId),policy:candidate.policy,reason,stagedByPersonId:member.personId,stagedByUid:ctx.uid,stagedAt:now};
        tx.create(db.doc(handoffRef.path+"/revisions/"+revision),record);
        tx.set(handoffRef,{...scope,revision,state:record.state,schemeId:record.schemeId,baseSchemeRevision:record.baseSchemeRevision,candidateRevision:record.candidateRevision,approvalRevision:record.approvalRevision,candidateDigest:record.candidateDigest,impactDigest:record.impactDigest,updatedAt:now});
        tx.create(db.collection(prefix+"grading_scheme_audit").doc(),{...scope,revision,action:"exact_subject_policy_staged",schemeId:record.schemeId,candidateRevision:record.candidateRevision,candidateDigest:record.candidateDigest,impactDigest:record.impactDigest,actorUid:ctx.uid,actorPersonId:member.personId,reason,createdAt:now});
        return {...scope,handoffRevision:revision,state:record.state,assignable:false};
      }
      return {...scope,impact,impactDigest:candidateImpactDigest,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,baseSchemeRevision:candidate.baseSchemeRevision,assignable:false,stageable,stagedCurrent,authorizedCurrent,canAuthorize,authorizationDigest:canAuthorize?authorizationDigest:null,proposedAssignmentRevision:(prior.exists?prior.data().revision:0)+1,stagedState:!handoff?"not_staged":stagedCurrent?"review_current_inactive":"restaging_required",expectedHandoffRevision:handoff?.revision||0,blockers,archivedCount:affected.filter(x=>x.status==="archived").length,existingAssignment:prior.exists};
    }
    if(preview)return {...scope,impact,impactDigest};
    if(input.expectedImpactDigest!==impactDigest)deny("failed-precondition","Subject policy impact changed. Review the current migration preview.");
    if(impact.blockedCount)deny("failed-precondition","This assignment would change a finalized class policy. Preserve historical grades and resolve the affected classes before migration.");
    const now=FieldValue.serverTimestamp();
    const row={...scope,revision:1,schemeId:input.schemeId,schemeRevision:scheme.revision,schemeName:scheme.name,settings,reason,migrationImpact:{offeringCount:impact.offeringCount,finalizedCount:impact.finalizedCount,changedCount:impact.changedCount,impactDigest},assignedByPersonId:member.personId,assignedByUid:ctx.uid,assignedAt:now};
    row.assignmentDigest=assignmentDigest(row);
    tx.create(ref,row);
    tx.create(db.doc(ref.path+"/revisions/1"),row);
    tx.create(db.collection(prefix+"grading_scheme_audit").doc(),{...row,action:"subject_grading_policy_assigned",actorUid:ctx.uid,createdAt:now});
    return {...scope,assignment:{...row,assignedAt:null}};
  });
}
function submissionFreezeEnabled(policy,env=process.env){
  return policy?.submissionFreezeEnabled===true&&env.ADMINERVA_ENABLE_SUBMISSION_FREEZE==="true";
}
const {freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable}=require("./school-grade-write-fence.js");
module.exports={assignmentSnapshot,assignmentDigest,verifyAssignmentRevision,policyImpact,subjectPolicyRef,subjectPolicyMatches,validatePinnedSettings,readSubjectPolicy,subjectPolicyOperation,submissionFreezeEnabled,freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable};
