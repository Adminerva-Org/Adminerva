"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const {FieldValue}=require("firebase-admin/firestore");
const {readApprovedExactCandidate,digest:exactCandidateDigest,validDraft,validApproval}=require("./school-exact-grading-policy.js");
const {normalizeAcademicTable}=require("./school-academic-transmutation.js");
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
  const snapshot=Object.fromEntries(["schoolId","subjectId","termId","yearId","revision","schemeId","schemeRevision","schemeName","settings","reason","migrationImpact","assignedByPersonId","assignedByUid"].map(k=>[k,row[k]??null]));
  if(row.settings?.gradeComputation==="exact_table_v1"||Object.hasOwn(row,"exactAssignment"))snapshot.exactAssignment=row.exactAssignment??null;
  return snapshot;
}
const assignmentDigest=row=>createHash("sha256").update(JSON.stringify(canonical(assignmentSnapshot(row)))).digest("hex");
// Build the exact canonical head/revision contract from already reviewed transaction inputs.
 // This is a preparation function, never a writer or an activation authority.
function prepareExactAssignment({scope,period,scheme,candidate,frozen,authorization,prior,affected}){
  const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
  const keys=["schoolId","subjectId","termId","yearId"];
  if(!keys.every(k=>id(scope[k])&&frozen?.[k]===scope[k]&&authorization?.[k]===scope[k])||
    !id(period.programId)||!["term","semester","quarter","trimester","custom"].includes(period.periodType)||
    scheme?.schoolId!==scope.schoolId||scheme.status!=="active"||!id(frozen.schemeId)||typeof scheme.name!=="string"||!scheme.name.trim()||
    frozen.state!=="staged_inactive"||authorization.state!=="authorized_inactive"||!positive(frozen.revision)||authorization.handoffRevision!==frozen.revision||
    !positive(candidate?.revision)||!positive(candidate.approvalRevision)||candidate.approvalRevision<=candidate.revision||
    !positive(scheme.revision)||scheme.revision!==candidate.baseSchemeRevision||frozen.baseSchemeRevision!==scheme.revision||authorization.baseSchemeRevision!==scheme.revision||
    frozen.candidateRevision!==candidate.revision||authorization.candidateRevision!==candidate.revision||frozen.approvalRevision!==candidate.approvalRevision||authorization.approvalRevision!==candidate.approvalRevision||
    frozen.candidateDigest!==candidate.digest||authorization.candidateDigest!==candidate.digest||authorization.schemeId!==frozen.schemeId||authorization.impactDigest!==frozen.impactDigest||
    !id(frozen.stagedByPersonId)||!id(authorization.authorizedByPersonId)||authorization.authorizedByPersonId===frozen.stagedByPersonId||!id(authorization.authorizedByUid)||
    !same(candidate.policy,frozen.policy)||exactCandidateDigest({schoolId:scope.schoolId,schemeId:frozen.schemeId,baseSchemeRevision:scheme.revision},candidate.revision,candidate.policy)!==candidate.digest||
    !Array.isArray(affected)||!affected.length||affected.length>100||affected.some(x=>x.status!=="active"||x.head)||!same(frozen.offeringIds,affected.map(x=>x.offeringId))||
    (prior&&!subjectPolicyMatches(prior,scope))||frozen.priorAssignmentRevision!==(prior?.revision??null)||frozen.priorSchemeId!==(prior?.schemeId??null)||frozen.priorSchemeRevision!==(prior?.schemeRevision??null)||
    authorization.priorAssignmentDigest!==(prior?assignmentDigest(prior):null)||authorization.proposedAssignmentRevision!==(prior?.revision||0)+1)
    deny("failed-precondition","Exact assignment preparation requires unchanged reviewed policy, authorization and class scope.");
  const basis={...scope,handoffRevision:frozen.revision,schemeId:frozen.schemeId,baseSchemeRevision:scheme.revision,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,impactDigest:frozen.impactDigest,priorAssignmentDigest:authorization.priorAssignmentDigest,proposedAssignmentRevision:authorization.proposedAssignmentRevision};
  if(authorization.authorizationDigest!==createHash("sha256").update(JSON.stringify(canonical(basis))).digest("hex"))deny("data-loss","Exact authorization digest requires reconciliation.");
  const app=candidate.policy.applicability,weights=candidate.policy.categoryWeights;
  if(!app||app.sectionId||(app.subjectId&&app.subjectId!==scope.subjectId)||(app.programId&&app.programId!==period.programId)||(app.periodTypes?.length&&!app.periodTypes.includes(period.periodType))||
    !Array.isArray(weights)||!weights.length||weights.length>20||weights.some(w=>typeof w?.category!=="string"||!w.category.trim()||typeof w.weight!=="number"||!Number.isFinite(w.weight)||w.weight<0||w.weight>100||Math.abs(w.weight*1000-Math.round(w.weight*1000))>1e-7)||new Set(weights.map(w=>w.category.toLocaleLowerCase("en"))).size!==weights.length||weights.reduce((n,w)=>n+Math.round(w.weight*1000),0)!==100000)deny("data-loss","Exact assignment policy requires reconciliation.");
  const table=normalizeAcademicTable(candidate.policy.academicTable);
  if(!same(table,candidate.policy.academicTable))deny("data-loss","Exact assignment table requires reconciliation.");
  const row={...scope,revision:basis.proposedAssignmentRevision,schemeId:frozen.schemeId,schemeRevision:scheme.revision,schemeName:scheme.name,
    settings:{gradeComputation:"exact_table_v1",categoryWeights:weights,academicTable:table},reason:authorization.reason,
    migrationImpact:{offeringCount:affected.length,finalizedCount:0,impactDigest:frozen.impactDigest},assignedByPersonId:authorization.authorizedByPersonId,assignedByUid:authorization.authorizedByUid,
    exactAssignment:{version:1,programId:period.programId,periodType:period.periodType,handoffRevision:frozen.revision,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,authorizationDigest:authorization.authorizationDigest,priorAssignmentDigest:basis.priorAssignmentDigest,offeringIds:[...frozen.offeringIds]}};
  return {...row,assignmentDigest:assignmentDigest(row)};
}
// Historical exact policy reader deliberately does not read today's scheme or candidate head.
// The returned data is evidence for integration; ordinary active policy resolution remains closed.
async function readExactAssignmentEvidence({db,tx,prefix,schoolId,row,offering}){
  const e=row?.exactAssignment,scope={schoolId,subjectId:offering?.subjectId,termId:offering?.termId,yearId:offering?.yearId};
  if(!tx||prefix!=="schools/"+schoolId+"/"||!e||e.version!==1||row.settings?.gradeComputation!=="exact_table_v1"||
    !Object.keys(scope).every(k=>id(scope[k])&&row[k]===scope[k])||!id(e.programId)||e.programId!==offering.programId||!positive(row.revision)||!positive(row.schemeRevision)||!id(row.schemeId)||!positive(e.handoffRevision)||!positive(e.candidateRevision)||row.assignmentDigest!==assignmentDigest(row))deny("data-loss","Exact assignment evidence requires reconciliation.");
  const ref=subjectPolicyRef(db,prefix,row.subjectId,row.termId),base=ref.path+"/exact_handoff/current",candidateBase=prefix+"grading_schemes/"+row.schemeId+"/exact_table_candidate/current";
  const immutable=(await tx.get(db.doc(ref.path+"/revisions/"+row.revision))).data();
  if(!immutable||immutable.assignmentDigest!==row.assignmentDigest||immutable.assignmentDigest!==assignmentDigest(immutable))deny("data-loss","Immutable exact assignment revision requires reconciliation.");
  const [frozen,authorization,draft,approval]=await Promise.all([base+"/revisions/"+e.handoffRevision,base+"/authorizations/"+e.handoffRevision,candidateBase+"/revisions/"+e.candidateRevision,candidateBase+"/approvals/"+e.candidateRevision].map(async path=>(await tx.get(db.doc(path))).data()));
  const schemeScope={schoolId,schemeId:row.schemeId};
  if(!validDraft(draft,schemeScope,e.candidateRevision)||!validApproval(approval,draft,schemeScope)||draft.baseSchemeRevision!==row.schemeRevision||draft.digest!==e.candidateDigest||approval.approvalRevision!==e.approvalRevision)deny("data-loss","Historical exact candidate approval requires reconciliation.");
  const prior=row.revision>1?(await tx.get(db.doc(ref.path+"/revisions/"+(row.revision-1)))).data():null;
  if(row.revision>1&&(!prior||prior.assignmentDigest!==assignmentDigest(prior)))deny("data-loss","Previous assignment revision requires reconciliation.");
  const expected=prepareExactAssignment({scope,period:{programId:e.programId,periodType:e.periodType},scheme:{schoolId,status:"active",revision:row.schemeRevision,name:row.schemeName},candidate:{revision:draft.revision,baseSchemeRevision:draft.baseSchemeRevision,approvalRevision:approval.approvalRevision,digest:draft.digest,policy:draft.policy},frozen,authorization,prior,affected:(e.offeringIds||[]).map(offeringId=>({offeringId,status:"active",head:null}))});
  if(expected.assignmentDigest!==row.assignmentDigest||!e.offeringIds.includes(offering.offeringId))deny("data-loss","Historical exact assignment evidence changed.");
  return {settings:{...expected.settings,appliedSchemeId:row.schemeId,appliedSchemeRevision:row.schemeRevision,appliedSchemeName:row.schemeName},candidate:{revision:draft.revision,approvalRevision:approval.approvalRevision,baseSchemeRevision:draft.baseSchemeRevision,digest:draft.digest,policy:draft.policy},assignmentRevision:row.revision,handoffRevision:e.handoffRevision,previewOnly:true};
}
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
      const prepared=authorizedCurrent?prepareExactAssignment({scope,period:{programId:period.programId,periodType:String(period.periodType||"term").trim().toLowerCase()},scheme,candidate,frozen,authorization,prior:prior.exists?prior.data():null,affected}):null;
      return {...scope,activationPreparation:prepared?{state:"prepared_inactive",assignmentRevision:prepared.revision,assignmentDigest:prepared.assignmentDigest,activationEnabled:false}:null,impact,impactDigest:candidateImpactDigest,candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,baseSchemeRevision:candidate.baseSchemeRevision,assignable:false,stageable,stagedCurrent,authorizedCurrent,canAuthorize,authorizationDigest:canAuthorize?authorizationDigest:null,proposedAssignmentRevision:(prior.exists?prior.data().revision:0)+1,stagedState:!handoff?"not_staged":stagedCurrent?"review_current_inactive":"restaging_required",expectedHandoffRevision:handoff?.revision||0,blockers,archivedCount:affected.filter(x=>x.status==="archived").length,existingAssignment:prior.exists};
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
module.exports={prepareExactAssignment,readExactAssignmentEvidence,assignmentSnapshot,assignmentDigest,verifyAssignmentRevision,policyImpact,subjectPolicyRef,subjectPolicyMatches,validatePinnedSettings,readSubjectPolicy,subjectPolicyOperation,submissionFreezeEnabled,freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable};
