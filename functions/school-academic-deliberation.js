"use strict";
/** Gated section-period deliberation. References canonical official grades;
 * never changes assessment scores, grades, releases or registrar packets. */
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {activeAssignment}=require("./school-academic-authority.js");
const {readDeliberationAttendance,conductAttendanceReadiness}=require("./school-deliberation-attendance.js");
const {actions:conductPolicyActions,readPinnedPolicy,conductPolicyOperation,numericResult,numericCurrent,countBasedEnabled}=require("./school-conduct-policy.js");
const {readFullPeriodPlacement,attendanceEvidence}=require("./school-conduct-attendance-evidence.js");
const {actions:awardPolicyActions,awardPolicyRef,normalizeAwards,normalizePolicy,validPolicy,compatibleConduct,evaluateAward,approverAuthority,awardPolicyOperation}=require("./school-academic-award-policy.js");
const {closedBinding,releaseMatches}=require("./school-deliberation-record-context.js");
const {correctedReleaseMatches}=require("./school-corrected-release-evidence.js");
const {conductScale,normalizeConsolidation,conductCurrent,conductDecision,correctionOutcome,nextFollowUp}=require("./school-deliberation-outcomes.js");
const hash=(...v)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const actions=new Set(["list_deliberations","list_deliberation_participants","get_deliberation","preview_deliberation","schedule_deliberation","open_deliberation","review_deliberation_student","save_deliberation_observation","reconcile_deliberation","close_deliberation","reopen_deliberation","submit_conduct_consolidation","decide_conduct_consolidation","list_deliberation_follow_ups","report_follow_up","verify_follow_up","return_follow_up","decide_academic_award",...awardPolicyActions,...conductPolicyActions]);
const decisions=new Set(["retain","review_evidence","remediation_review","correction_referral","conference_preparation","defer"]);
const grade=v=>Number.isInteger(v)&&v>=0&&v<=100;
function normalizeCriteria(raw){
  if(!raw||!grade(raw.passingGrade)||!grade(raw.borderlineGrade)||raw.borderlineGrade<raw.passingGrade||
    !Array.isArray(raw.awards)||raw.awards.length>10)deny("invalid-argument","Specify school-approved passing, borderline and award criteria.");
  const awards=normalizeAwards(raw.awards);
  const conductValues=raw.conductValues??[];
  if(!Array.isArray(conductValues)||conductValues.length>12||conductValues.some(v=>typeof v!=="string"||!v.trim()||v.trim().length>80)||new Set(conductValues.map(v=>v.trim().toLowerCase())).size!==conductValues.length)deny("invalid-argument","Choose distinct school-approved conduct values.");
  return {passingGrade:raw.passingGrade,borderlineGrade:raw.borderlineGrade,awards,conductValues:conductValues.map(v=>v.trim()),conductScale:conductScale(raw.conductScale,conductValues),averageMethod:"equal_subject_preview_v1"};
}
// Reopening suspends the old outcome; it does not approve the replacement.
function correctionReopenBinding({scope,session,closure,head,caseRow,offeringId}){
 const hold=head?.academicRecordReview,o=head?.officialRecording;
 if(!hold||hold.state!=="pending_review"||!id(hold.personId)||typeof hold.caseId!=="string"||!caseRow||
    !["yearId","programId","termId","sectionId","schoolId"].every(k=>caseRow[k]===scope[k])||
    head.schoolId!==scope.schoolId||head.offeringId!==offeringId||caseRow.offeringId!==offeringId||
    caseRow.caseId!==hold.caseId||caseRow.personId!==hold.personId||caseRow.state!=="applied"||
    !positive(caseRow.officialRevision)||caseRow.appliedRevision!==caseRow.officialRevision+1||
    hold.caseId!==hash(offeringId,hold.personId,caseRow.officialRevision)||hold.revision!==head.revision||
    head.revision!==caseRow.appliedRevision||head.sourceDigest!==caseRow.appliedSourceDigest||
    o?.origin!=="approved_grade_correction"||o.correctionCaseId!==hold.caseId||o.finalizationRevision!==head.revision||
    o.schoolId!==scope.schoolId||o.offeringId!==offeringId||o.sourceDigest!==head.sourceDigest||
    session?.state!=="closed"||!positive(session.closedRevision)||closure?.evidenceDigest!==session.evidenceDigest||
    !Array.isArray(closure?.studentBindings)||closure.studentBindings.length>100)return null;
 const matches=closure.studentBindings.filter(b=>b.personId===hold.personId);
 if(matches.length!==1||!id(matches[0].registrationId))return null;
 const binding=closedBinding(closure,scope,hold.personId,matches[0].registrationId,session.sessionId,session.closedRevision);
 const prior=binding?.gradeBindings.filter(g=>g.offeringId===offeringId)||[];
 if(prior.length!==1||prior[0].revision!==caseRow.officialRevision||prior[0].sourceDigest!==caseRow.officialSourceDigest||prior[0].subjectId!==caseRow.subjectId)return null;
 return {offeringId,caseId:hold.caseId,personId:hold.personId,previousRevision:caseRow.officialRevision,replacementRevision:head.revision};
}
function standing(grades,criteria){
  if(!grades.length||grades.some(g=>!grade(g.finalGrade))||new Set(grades.map(g=>g.subjectId)).size!==grades.length)
    return {complete:false,average:null,flags:["incomplete_or_ambiguous_grade_evidence"],awardCandidates:[],awardReview:[]};
  const total=grades.reduce((sum,g)=>sum+g.finalGrade,0),count=grades.length,lowest=Math.min(...grades.map(g=>g.finalGrade));
  const flags=[];if(lowest<criteria.passingGrade)flags.push("below_passing_grade");if(grades.some(g=>g.finalGrade>=criteria.passingGrade&&g.finalGrade<=criteria.borderlineGrade))flags.push("borderline_grade");
  const awardReview=criteria.awards.map(a=>({name:a.name,averageMet:total*100>=Math.round(a.minimumAverage*100)*count,subjectMinimumMet:lowest>=a.minimumSubjectGrade}));
  if(awardReview.some(a=>a.averageMet&&!a.subjectMinimumMet))flags.push("award_subject_minimum_review");
  return {complete:true,average:Math.round(total*100/count)/100,flags,awardCandidates:awardReview.filter(a=>a.averageMet&&a.subjectMinimumMet).map(a=>a.name),awardReview};
}
function normalizeObservation(input,criteria){
  const note=typeof input.note==="string"?input.note.trim():"";
  if(!criteria.conductValues.includes(input.value)||!["observed_strength","needs_support","insufficient_evidence"].includes(input.observation)||note.length<8||note.length>500)deny("invalid-argument","Select a configured value, observation and specific evidence.");
  return {value:input.value,observation:input.observation,note};
}
function normalizeAwardDecision(input,student){
  const status=input.awardReview,selected=input.awardName??null;
  if(!["not_reviewed","reviewed","follow_up_required","academic_eligibility_confirmed"].includes(status))deny("invalid-argument","Choose the award review status.");
  if(status==="academic_eligibility_confirmed"&&(!student.standing.complete||!student.standing.awardCandidates.includes(selected)))deny("failed-precondition","Only a verified academic candidate can be confirmed for further award processing.");
  if(status!=="academic_eligibility_confirmed"&&selected!==null)deny("invalid-argument","Select an award only when confirming academic eligibility.");
  return {awardReview:status,awardName:selected};
}
function normalizeFollowUp(input,student,participantIds,now){
  const required=["review_evidence","remediation_review","correction_referral","conference_preparation","defer"].includes(input.decision)||input.conductReview==="follow_up_required"||input.awardReview==="follow_up_required";
  if(!required)return null;
  const f=input.followUp;
  if(!f||!participantIds.includes(f.ownerPersonId)||!Number.isSafeInteger(f.dueAt)||f.dueAt<=now||f.dueAt>now+366*86400000)deny("invalid-argument","Select a designated follow-up owner and due date.");
  const target=input.decision==="correction_referral"?student.grades.find(g=>g.offeringId===f.offeringId):null;
  if(input.decision==="correction_referral"&&!target)deny("invalid-argument","Choose the exact subject grade for the formal correction referral.");
  return {ownerPersonId:f.ownerPersonId,dueAt:f.dueAt,state:"pending",offeringId:target?.offeringId||null,officialRevision:target?.revision||null};
}
function sessionTransition(row,action,now,reason){
  if(!row||!positive(row.revision)||!Number.isSafeInteger(now))deny("failed-precondition","Deliberation session requires reconciliation.");
  if(action==="open_deliberation"&&row.state==="scheduled"&&now>=row.opensAt&&now<row.closesAt)return "open";
  if(action==="close_deliberation"&&row.state==="open")return "closed";
  if(action==="reopen_deliberation"&&row.state==="closed"&&typeof reason==="string"&&reason.trim().length>=8)return "open";
  deny("failed-precondition","The session state or review window does not permit this operation.");
}
function writable(row,now){return row?.state==="open"&&now>=row.opensAt&&now<row.closesAt;}
async function deliberationOperation({db,ctx,prefix,input,officialRecordingMatches,gradeSubmissionEvidenceMatches,recordedApprovalReleaseMatches,gradeApprovalStages,environment=process.env}){
  if(ctx.platformOverride)deny("permission-denied","Actual school authority required.");
  if(!actions.has(input.action))deny("invalid-argument","Unknown deliberation operation.");
  if(environment.ADMINERVA_ENABLE_DELIBERATION!=="true")deny("failed-precondition","Deliberation rollout is not enabled.");
  if(awardPolicyActions.has(input.action))return awardPolicyOperation({db,ctx,prefix,input,environment});
  if(conductPolicyActions.has(input.action))return conductPolicyOperation({db,ctx,prefix,input,environment});
  if(input.action==="list_deliberations")return db.runTransaction(async tx=>{
    const read=async p=>(await tx.get(db.doc(p))).data();
    const school=await read("platform_schools/"+ctx.schoolId),member=await read(prefix+"memberships/"+ctx.uid);
    if(!["active","pilot"].includes(school?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!id(member.personId)||!Array.isArray(member.roles))deny("permission-denied","Active school staff membership required.");
    const person=await read(prefix+"people/"+member.personId);
    if(person?.schoolId!==ctx.schoolId||person.status!=="active"||person.kind!=="staff"||person.authUid!==ctx.uid)deny("permission-denied","Linked staff identity required.");
    const admin=member.roles.includes("school_admin");
    if(!admin){const a=await read(prefix+"staff_appointments/"+member.personId);if(a?.schoolId!==ctx.schoolId||a.personId!==member.personId||a.status!=="active")deny("permission-denied","Current staff appointment required.");}
    let query=db.collection(prefix+"academic_deliberations");if(!admin)query=query.where("participantPersonIds","array-contains",member.personId);
    const result=await tx.get(query.limit(51)),rows=[];
    if(result.size>50)deny("resource-exhausted","Session history requires pagination.");
    for(const d of result.docs){const r=d.data();if(r.schoolId!==ctx.schoolId||![r.yearId,r.programId,r.termId,r.sectionId].every(id)||r.sessionId!==d.id||d.id!==hash(r.yearId,r.programId,r.termId,r.sectionId)||(!admin&&!r.participantPersonIds?.includes(member.personId)))continue;
      const [term,section]=await Promise.all([read(prefix+"terms/"+r.termId),read(prefix+"sections/"+r.sectionId)]);
      if(term?.schoolId!==ctx.schoolId||section?.schoolId!==ctx.schoolId||term.yearId!==r.yearId||term.programId!==r.programId||section.programId!==r.programId)continue;
      rows.push({yearId:r.yearId,programId:r.programId,termId:r.termId,sectionId:r.sectionId,sessionId:r.sessionId,state:r.state,opensAt:r.opensAt,closesAt:r.closesAt,label:String(section.name||"Section")+" · "+String(term.name||"Period")});
    }
    return {schoolId:ctx.schoolId,rows,canSchedule:admin};
  });
  const {yearId,programId,termId,sectionId}=input;
  if(![yearId,programId,termId,sectionId].every(id))deny("invalid-argument","Choose the exact school year, program, period and section.");
  const scope={schoolId:ctx.schoolId,yearId,programId,termId,sectionId},sessionId=hash(yearId,programId,termId,sectionId);
  const ref=db.doc(prefix+"academic_deliberations/"+sessionId);
  return db.runTransaction(async tx=>{
    const read=async path=>(await tx.get(db.doc(path))).data(),get=path=>read(prefix+path);
    const [school,member,year,program,term,section,row]=await Promise.all([read("platform_schools/"+ctx.schoolId),get("memberships/"+ctx.uid),get("academic_years/"+yearId),get("academic_programs/"+programId),get("terms/"+termId),get("sections/"+sectionId),get("academic_deliberations/"+sessionId)]);
    const own=x=>x?.schoolId===ctx.schoolId,active=x=>own(x)&&x.status==="active",same=x=>Object.keys(scope).every(k=>x?.[k]===scope[k]);
    if(!["active","pilot"].includes(school?.state)||!active(member)||!id(member.personId)||!Array.isArray(member.roles))deny("permission-denied","Active school membership required.");
    const person=await get("people/"+member.personId);
    if(!active(person)||person.kind!=="staff"||person.authUid!==ctx.uid)deny("permission-denied","Linked staff identity required.");
    if(![year,program,term,section].every(active)||term.yearId!==yearId||term.programId!==programId||section.programId!==programId)deny("failed-precondition","Academic section scope is unavailable.");
    const admin=member.roles.includes("school_admin");
    if(row&&(!same(row)||row.sessionId!==sessionId||!positive(row.revision)||!Array.isArray(row.participantPersonIds)||!id(row.leaderPersonId)||!row.participantPersonIds.includes(row.leaderPersonId)))deny("data-loss","Session scope requires reconciliation.");
    const snapshot=await tx.get(db.collection(prefix+"course_offerings").where("termId","==",termId).where("sectionId","==",sectionId).where("yearId","==",yearId).limit(21));
    if(snapshot.size>20)deny("resource-exhausted","Deliberation supports up to 20 offerings in this initial section workflow.");
    const offerings=snapshot.docs.filter(d=>d.data().status==="active");
    if(offerings.some(d=>!same(d.data())||!id(d.data().subjectId)))deny("data-loss","Course offering scope requires reconciliation.");
    const offeringIds=new Set(offerings.map(d=>d.id));
    async function authority(personId,leader=false){
      if(!id(personId))return null;
      const p=await get("people/"+personId);
      if(!active(p)||p.kind!=="staff"||!id(p.authUid))return null;
      const [m,a,auth]=await Promise.all([get("memberships/"+p.authUid),get("staff_appointments/"+personId),get("staff_appointments/"+personId+"/academic_approval_authority/current")]);
      if(!active(m)||m.personId!==personId||!Array.isArray(m.roles)||!active(a)||a.personId!==personId||!positive(a.revision))return null;
      const args={schoolId:ctx.schoolId,uid:p.authUid,member:m,person:p,appointment:a,authority:auth};
      const management=activeAssignment({...args,kind:"principal",scopeId:null})||activeAssignment({...args,kind:"shs_coordinator",scopeId:programId});
      if(leader)return management?{personId,appointmentRevision:a.revision,authorityRevision:management.authorityRevision}:null;
      if(management)return {personId,appointmentRevision:a.revision};
      if(!m.roles.includes("teacher"))return null;
      const grants=await tx.get(db.collection(prefix+"staff_assignments").where("teacherUid","==",p.authUid).limit(201));
      if(grants.size>200)deny("resource-exhausted","Staff assignment review requires reconciliation.");
      const advisers=await tx.get(db.collection(prefix+"section_advisers").where("sectionId","==",sectionId).limit(101));
      if(advisers.size>100)deny("resource-exhausted","Section adviser history requires reconciliation.");
      if(!grants.docs.some(d=>{const g=d.data();return active(g)&&g.teacherUid===p.authUid&&offeringIds.has(g.offeringId);})&&!advisers.docs.some(d=>{const a=d.data();return active(a)&&a.teacherUid===p.authUid&&a.sectionId===sectionId&&a.yearId===yearId;}))return null;
      return {personId,appointmentRevision:a.revision};
    }
    const participant=Boolean(row?.participantPersonIds.includes(member.personId));
    const leader=Boolean(participant&&row.leaderPersonId===member.personId);
    if(!admin&&!participant)deny("permission-denied","Only the designated session participants may access deliberation.");
    if(participant&&!await authority(member.personId,leader))deny("permission-denied","Current section deliberation authority is unavailable.");
    const metadata=row?{sessionId,conductPolicyRevision:row.conductPolicyRevision||null,awardPolicy:row.awardPolicy||null,revision:row.revision,state:row.state,opensAt:row.opensAt,closesAt:row.closesAt,leaderPersonId:row.leaderPersonId,participantPersonIds:row.participantPersonIds,criteria:row.criteria,evidenceDigest:row.evidenceDigest||null,bindings:row.bindings||[]}:null;
    if(input.action==="list_deliberation_participants"){
      if(!admin||row)deny("permission-denied","Only an actual School Administrator may configure a new session.");
      const staff=await tx.get(db.collection(prefix+"people").where("kind","==","staff").limit(101));
      if(staff.size>100)deny("resource-exhausted","Staff candidate discovery requires pagination.");
      const candidates=[];
      for(const d of staff.docs){const p=d.data();if(!active(p)||d.id===member.personId||!id(d.id))continue;
        const canLead=Boolean(await authority(d.id,true));
        if(canLead||await authority(d.id,false))candidates.push({personId:d.id,name:String(p.displayName||"Staff").slice(0,160),canLead});}
      return {...scope,candidates};
    }
    if(input.action==="get_deliberation")return {...scope,session:metadata,canSchedule:admin&&!row,canLead:leader,canReview:participant};
    const now=Date.now(),reason=typeof input.reason==="string"?input.reason.trim():"";
    if(input.action==="schedule_deliberation"){
      if(!admin||row||input.expectedRevision!==0||input.confirmReviewed!==true||!id(input.leaderPersonId)||input.leaderPersonId===member.personId||
        !Array.isArray(input.participantPersonIds)||input.participantPersonIds.length>20||input.participantPersonIds.some(p=>!id(p))||new Set(input.participantPersonIds).size!==input.participantPersonIds.length||
        !Number.isSafeInteger(input.opensAt)||!Number.isSafeInteger(input.closesAt)||input.closesAt<=Math.max(now,input.opensAt)||input.closesAt-input.opensAt>31*86400000||reason.length<8||reason.length>500)deny("failed-precondition","Review the session schedule, independent leader, participants and school-approved criteria.");
      const participantPersonIds=[...new Set([input.leaderPersonId,...input.participantPersonIds])].sort();
      if(participantPersonIds.includes(member.personId))deny("permission-denied","An administrator cannot grant themselves session access.");
      for(const p of participantPersonIds)if(!await authority(p,p===input.leaderPersonId))deny("failed-precondition","A designated participant lacks current section authority or appointment.");
      const criteria=normalizeCriteria(input.criteria);
      const policyScope={schoolId:ctx.schoolId,yearId,programId,termId},conductPolicy=await readPinnedPolicy({db,tx,prefix,scope:policyScope,revision:input.conductPolicyRevision??null,requireActive:true});
      if(conductPolicy){if(conductPolicy.rubric.criteria.some(c=>c.kind==="verified_count")&&!countBasedEnabled(environment))deny("failed-precondition","Count-based conduct rollout is not enabled.");if(criteria.conductValues.length||criteria.conductScale.length)deny("invalid-argument","Use the pinned numeric conduct policy, not session-local ratings.");criteria.conductValues=conductPolicy.rubric.criteria.map(c=>c.label);criteria.conductScale=conductPolicy.rubric.letterBands.map(b=>b.code);}
      if(criteria.awards.length)deny("invalid-argument","Configure awards in the school program/period award policy, not individual sessions.");
      let awardPolicy=null;
      if(input.awardPolicyRevision!==null&&input.awardPolicyRevision!==undefined){
        const policyScope={schoolId:ctx.schoolId,yearId,programId,termId},policyRef=awardPolicyRef(db,prefix,programId,termId),current=(await tx.get(policyRef)).data();
        if(!positive(input.awardPolicyRevision)||!validPolicy(current,policyScope)||current.revision!==input.awardPolicyRevision)deny("failed-precondition","The school award policy changed. Review the current revision.");
        const immutable=(await tx.get(policyRef.collection("revisions").doc(String(current.revision)))).data();
        if(!validPolicy(immutable,policyScope)||immutable.revision!==current.revision||JSON.stringify(normalizePolicy(immutable))!==JSON.stringify(normalizePolicy(current)))deny("data-loss","Award policy revision requires reconciliation.");
        if(current.approverPersonId===input.leaderPersonId||!participantPersonIds.includes(current.approverPersonId)||!await approverAuthority({db,tx,prefix,schoolId:ctx.schoolId,programId,personId:current.approverPersonId}))deny("failed-precondition","Include the policy-designated independent award approver among session participants, distinct from the leader.");
        if(current.awards.some(a=>a.minimumConductGrade!=null)&&!conductPolicy)deny("failed-precondition","The award policy requires an approved numeric conduct rubric.");
        if(!compatibleConduct(current.awards,criteria.conductValues,criteria.conductScale))deny("failed-precondition","The conduct scale must cover all award policy ratings.");
        awardPolicy={revision:current.revision,...normalizePolicy(current)};criteria.awards=awardPolicy.awards;
      }else{const current=(await tx.get(awardPolicyRef(db,prefix,programId,termId))).data();if(current)deny("failed-precondition","This program and period has a school award policy. Pin the current revision.");}
      const next={...scope,sessionId,awardPolicy,conductPolicyRevision:conductPolicy?.revision||null,revision:1,state:"scheduled",opensAt:input.opensAt,closesAt:input.closesAt,leaderPersonId:input.leaderPersonId,participantPersonIds,criteria,configuredByPersonId:member.personId,createdAt:FieldValue.serverTimestamp()};
      tx.create(ref,next);const event={...scope,sessionId,revision:1,action:"academic_deliberation_scheduled",actorPersonId:member.personId,actorUid:ctx.uid,reason,participantCount:participantPersonIds.length,createdAt:FieldValue.serverTimestamp()};
      tx.create(ref.collection("events").doc("1"),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);
      return {...scope,sessionId,revision:1,state:"scheduled"};
    }
    if(!participant||!row)deny("permission-denied","Only appointed participants may inspect student deliberation evidence.");
    const criteria=normalizeCriteria(row.criteria);
    const conductPolicy=await readPinnedPolicy({db,tx,prefix,scope:{schoolId:ctx.schoolId,yearId,programId,termId},revision:row.conductPolicyRevision??null});
    if(conductPolicy&&(JSON.stringify(criteria.conductValues)!==JSON.stringify(conductPolicy.rubric.criteria.map(c=>c.label))||JSON.stringify(criteria.conductScale)!==JSON.stringify(conductPolicy.rubric.letterBands.map(b=>b.code))))deny("data-loss","Session conduct policy requires reconciliation.");
    const awardPolicy=row.awardPolicy||null;
    if(awardPolicy){const policyScope={schoolId:ctx.schoolId,yearId,programId,termId},immutable=(await tx.get(awardPolicyRef(db,prefix,programId,termId).collection("revisions").doc(String(awardPolicy.revision)))).data();if(!positive(awardPolicy.revision)||!validPolicy(immutable,policyScope)||immutable.revision!==awardPolicy.revision||JSON.stringify(normalizePolicy(immutable))!==JSON.stringify(normalizePolicy(awardPolicy))||JSON.stringify(criteria.awards)!==JSON.stringify(normalizeAwards(immutable.awards))||!compatibleConduct(criteria.awards,criteria.conductValues,criteria.conductScale)||awardPolicy.approverPersonId===row.leaderPersonId||!row.participantPersonIds.includes(awardPolicy.approverPersonId))deny("data-loss","Pinned award policy requires reconciliation.");}
    const awardApprover=Boolean(awardPolicy&&awardPolicy.approverPersonId===member.personId&&!leader&&await approverAuthority({db,tx,prefix,schoolId:ctx.schoolId,programId,personId:member.personId}));
    const adviserGrants=await tx.get(db.collection(prefix+"section_advisers").where("sectionId","==",sectionId).limit(101));
    if(adviserGrants.size>100)deny("resource-exhausted","Section adviser history requires reconciliation.");
    const activeAdvisers=adviserGrants.docs.filter(d=>{const a=d.data();return active(a)&&a.sectionId===sectionId&&a.yearId===yearId;});
    const adviser=member.roles.includes("teacher")&&activeAdvisers.length===1&&activeAdvisers[0].data().teacherUid===ctx.uid;
    if(["list_deliberation_follow_ups","report_follow_up","verify_follow_up","return_follow_up"].includes(input.action)){
      if(!["open","closed"].includes(row.state))deny("failed-precondition","Follow-up review is not available before the session opens.");
      const reviewSnap=await tx.get(ref.collection("student_reviews").limit(101));if(reviewSnap.size>100)deny("resource-exhausted","Follow-up history requires pagination.");
      const eligible=[];
      for(const d of reviewSnap.docs){const review=d.data();if(!same(review)||review.sessionId!==sessionId||review.personId!==d.id||!id(review.personId)||!positive(review.revision))deny("data-loss","Student review scope requires reconciliation.");if(!review.followUp||(!leader&&review.followUp.ownerPersonId!==member.personId))continue;
        const resolutionRef=d.ref.collection("follow_up_resolutions").doc(String(review.revision)),resolution=(await tx.get(resolutionRef)).data();
        if(resolution&&(!same(resolution)||resolution.sessionId!==sessionId||resolution.personId!==review.personId||resolution.reviewRevision!==review.revision||resolution.ownerPersonId!==review.followUp.ownerPersonId||!positive(resolution.revision)||!["reported","returned","resolved"].includes(resolution.state)))deny("data-loss","Follow-up resolution requires reconciliation.");
        let caseOutcome=null;
        if(review.decision==="correction_referral"){const f=review.followUp;if(typeof f.offeringId!=="string"||!positive(f.officialRevision))deny("data-loss","Correction referral scope requires reconciliation.");const caseId=hash(f.offeringId,review.personId,f.officialRevision),caseRow=await get("academic_grade_corrections/"+caseId);if(caseRow&&caseRow.caseId!==caseId)deny("data-loss","Formal correction case identity requires reconciliation.");caseOutcome=correctionOutcome(caseRow,scope,review);if(caseOutcome?.caseState==="applied"){const [receipt,gradeRow]=await Promise.all([get("academic_grade_submissions/"+hash(f.offeringId,caseOutcome.appliedRevision)),get("class_record_period_grades/"+hash(f.offeringId,review.personId)+"/revisions/"+caseOutcome.appliedRevision)]);if(!receipt||receipt.schoolId!==ctx.schoolId||receipt.offeringId!==f.offeringId||receipt.finalizationRevision!==caseOutcome.appliedRevision||receipt.state!=="officially_recorded"||receipt.correctionCaseId!==caseId||!gradeRow||gradeRow.schoolId!==ctx.schoolId||gradeRow.offeringId!==f.offeringId||gradeRow.personId!==review.personId||gradeRow.finalizationRevision!==caseOutcome.appliedRevision||gradeRow.sourceDigest!==receipt.sourceDigest||gradeRow.finalGrade!==caseRow.proposedFinalGrade)deny("data-loss","Applied correction receipt requires reconciliation.");}}
        const learner=await get("people/"+review.personId);if(!own(learner)||learner.kind!=="student")deny("data-loss","Follow-up student identity requires reconciliation.");
        eligible.push({review,resolutionRef,resolution,caseOutcome,name:String(learner.displayName||"Student").slice(0,160)});
      }
      if(input.action==="list_deliberation_follow_ups")return {...scope,sessionRevision:row.revision,rows:eligible.map(({review,resolution,caseOutcome,name})=>({personId:review.personId,name,reviewRevision:review.revision,decision:review.decision,followUp:review.followUp,state:resolution?.state||"pending",resolutionRevision:resolution?.revision||0,overdue:resolution?.state!=="resolved"&&review.followUp.dueAt<now,caseOutcome,reportReason:resolution?.reportReason||null,verificationReason:resolution?.verificationReason||null,canReport:review.followUp.ownerPersonId===member.personId&&!leader&&["pending","returned"].includes(resolution?.state||"pending"),canVerify:leader&&review.followUp.ownerPersonId!==member.personId&&resolution?.state==="reported"}))};
      const item=eligible.find(x=>x.review.personId===input.personId&&x.review.revision===input.expectedReviewRevision);
      if(!item||input.expectedRevision!==row.revision||input.expectedResolutionRevision!==(item.resolution?.revision||0)||input.confirmReviewed!==true)deny("failed-precondition","Refresh the exact assigned follow-up before deciding.");
      const next=nextFollowUp({review:item.review,prior:item.resolution,actor:member.personId,leader:row.leaderPersonId,action:input.action,reason,caseOutcome:item.caseOutcome,now});
      const revision=row.revision+1,stamp=FieldValue.serverTimestamp(),record={...scope,...next,sessionId,personId:item.review.personId,reviewRevision:item.review.revision,ownerPersonId:item.review.followUp.ownerPersonId,revision,updatedAt:stamp};
      tx.set(item.resolutionRef,record);tx.create(item.resolutionRef.collection("revisions").doc(String(revision)),record);tx.update(ref,{revision,updatedAt:stamp});
      const event={...scope,sessionId,personId:item.review.personId,reviewRevision:item.review.revision,revision,action:"academic_deliberation_follow_up_"+next.state,workflow:"academic_deliberation",auditSchemaVersion:1,actorPersonId:member.personId,actorUid:ctx.uid,createdAt:stamp};tx.create(ref.collection("events").doc(String(revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);return {...scope,sessionId,revision,state:next.state};
    }
    // Canonical registration cohort, then exact offering/roster/official revision.
    const reg=await tx.get(db.collection(prefix+"student_registrations").where("termId","==",termId).where("sectionId","==",sectionId).where("yearId","==",yearId).limit(201));
    if(reg.size>200)deny("resource-exhausted","Section registration history requires pagination.");
    const currentRegs=reg.docs.filter(d=>d.data().status==="active");
    if(!currentRegs.length||currentRegs.length>100||currentRegs.some(d=>!same(d.data())||!id(d.data().personId))||new Set(currentRegs.map(d=>d.data().personId)).size!==currentRegs.length)deny("failed-precondition","Official registration cohort requires reconciliation.");
    const people=new Map();
    const studentPeople=await Promise.all(currentRegs.map(d=>get("people/"+d.data().personId)));
    currentRegs.forEach((d,i)=>{const p=studentPeople[i];if(!active(p)||p.kind!=="student")deny("failed-precondition","Student identity requires reconciliation.");people.set(d.data().personId,{personId:d.data().personId,name:String(p.displayName||"Student").slice(0,160),registrationId:d.id,grades:[],missing:[]});});
    const attendance=await readDeliberationAttendance({db,tx,prefix,scope,year,term,personIds:[...people.keys()]});
    const attendanceContext={state:attendance.state,through:attendance.through,coverage:attendance.coverage,scheduleRevision:attendance.scheduleRevision};
    const countBased=Boolean(conductPolicy?.rubric.criteria.some(c=>c.kind==="verified_count"));
    const conductAttendanceByPerson=new Map();
    if(countBased){
      for(const d of currentRegs){const registration=d.data(),personId=registration.personId;let evidence=null,state="rollout_disabled";
        if(countBasedEnabled(environment)){
          const placement=await readFullPeriodPlacement({db,tx,prefix,scope,personId,registrationId:d.id,registration,term,year,timezone:attendance.timezone});
          try{evidence=attendanceEvidence({scope,personId,registrationId:d.id,policy:conductPolicy,placement,attendance,periodEndDate:term.endDate});state="verified";}catch(error){if(!(error instanceof TenantAccessError)||error.code!=="failed-precondition")throw error;state=placement?"attendance_or_policy_review_required":"full_period_placement_review_required";}
        }
        conductAttendanceByPerson.set(personId,{evidence,state});
      }
    }
    const observationSnap=await tx.get(ref.collection("observations").limit(1001));
    if(observationSnap.size>1000)deny("resource-exhausted","Conduct observation history requires pagination.");
    const observations=new Map();
    for(const doc of observationSnap.docs){const o=doc.data();if(!same(o)||o.sessionId!==sessionId||!id(o.personId)||!row.participantPersonIds.includes(o.actorPersonId)||doc.id!==hash(o.personId,o.actorPersonId,o.value)||!positive(o.revision)||!criteria.conductValues.includes(o.value))deny("data-loss","Conduct observation ownership requires reconciliation.");if(!observations.has(o.personId))observations.set(o.personId,[]);observations.get(o.personId).push(o);}
    const bindings=[],correctionHolds=[];
    const priorClosure=leader&&row.state==="closed"&&positive(row.closedRevision)?await get("academic_deliberations/"+sessionId+"/closures/"+row.closedRevision):null;
    for(const d of offerings){
      const o=d.data(),offeringId=d.id,head=await get("class_record_finalizations/"+offeringId);
      const enroll=await tx.get(db.collection(prefix+"enrollments").where("offeringId","==",offeringId).limit(201));
      if(enroll.size>200)deny("resource-exhausted","Class enrollment history requires pagination.");
      const enrolled=enroll.docs.map(x=>x.data()).filter(x=>x.status==="active");
      if(enrolled.some(x=>!same(x)||x.offeringId!==offeringId||x.subjectId!==o.subjectId||!id(x.personId))||new Set(enrolled.map(x=>x.personId)).size!==enrolled.length)deny("data-loss","Class enrollment scope requires reconciliation.");
      const enrollmentByPerson=new Map(enrolled.map(x=>[x.personId,x]));
      const expected=[...people.values()].filter(p=>o.rosterMode!=="selective"||enrollmentByPerson.has(p.personId));
      if(!["section","selective"].includes(o.rosterMode))deny("failed-precondition","Class roster mode must be reviewed before deliberation.");
      const verified=head&&officialRecordingMatches(head,ctx.schoolId,offeringId)&&!head.academicRecordReview&&positive(head.revision)&&same({...head,programId:head.programId??o.programId})&&head.subjectId===o.subjectId;
      if(priorClosure&&head?.academicRecordReview&&typeof head.academicRecordReview.caseId==="string"&&/^[a-f0-9]{64}$/.test(head.academicRecordReview.caseId)){
        const caseRow=await get("academic_grade_corrections/"+head.academicRecordReview.caseId);
        const hold=correctionReopenBinding({scope,session:row,closure:priorClosure,head,caseRow,offeringId});
        if(hold)correctionHolds.push(hold);
      }
      let grades=[];
      if(verified){
        const header=await get("class_record_finalizations/"+offeringId+"/revisions/"+head.revision);
        if(!Array.isArray(header?.personIds)||header.personIds.length>100||header.personIds.some(p=>!id(p)))deny("data-loss","Official revision roster requires reconciliation.");
        const receipt=await get("academic_grade_submissions/"+head.officialRecording.submissionId);
        if(receipt?.schoolId!==ctx.schoolId||receipt.offeringId!==offeringId||!same(receipt)||receipt.subjectId!==o.subjectId||receipt.state!=="officially_recorded"||receipt.finalizationRevision!==head.revision||receipt.sourceDigest!==head.sourceDigest||receipt.officialRecording?.recordedByPersonId!==head.officialRecording.recordedByPersonId)deny("data-loss","Official recording receipt requires reconciliation.");
        if(head.officialRecording.origin==="approved_grade_correction"){
          const release=await get("class_record_finalizations/"+offeringId+"/corrected_releases/"+head.revision);
          grades=await Promise.all(header.personIds.map(p=>get("class_record_period_grades/"+hash(offeringId,p)+"/revisions/"+head.revision)));
          if(!grades.length||grades.some(g=>!correctedReleaseMatches({head,header,grade:g,receipt:release,scope:{...scope,offeringId,subjectId:o.subjectId}}))||
             !gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering:o,revision:head.revision,sheetRevision:head.sheetRevision,sourceDigest:head.sourceDigest,head,header,grades}))deny("data-loss","Corrected grade release receipt requires reconciliation.");
        }else{
        if(typeof receipt.approval?.requiresShsCoordinator!=="boolean"||typeof recordedApprovalReleaseMatches!=="function"||typeof gradeApprovalStages!=="function")
          deny("data-loss","Official approval history requires reconciliation.");
        const submissionPath="academic_grade_submissions/"+head.officialRecording.submissionId,
          stages=gradeApprovalStages(receipt.approval.requiresShsCoordinator);
        const [decisions,recordingEvent]=await Promise.all([
          Promise.all(stages.map((_,i)=>get(submissionPath+"/decisions/"+String(i+2)))),
          get(submissionPath+"/decisions/"+String(stages.length+2))
        ]);
        if(!recordedApprovalReleaseMatches({head,submission:receipt,decisions,recordingEvent,schoolId:ctx.schoolId,offeringId,offering:o}))
          deny("data-loss","Official grade approval and recording evidence requires reconciliation before deliberation.");
        grades=await Promise.all(header.personIds.map(p=>get("class_record_period_grades/"+hash(offeringId,p)+"/revisions/"+head.revision)));
        if(!gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering:o,revision:head.revision,sheetRevision:head.sheetRevision,sourceDigest:head.sourceDigest,head,header,grades}))deny("data-loss","Official grade evidence requires reconciliation.");
        }
        bindings.push({offeringId,revision:head.revision,sourceDigest:head.sourceDigest});
      }
      const byPerson=new Map(grades.map(g=>[g.personId,g]));
      const subject=await get("subjects/"+o.subjectId);if(!active(subject))deny("failed-precondition","Subject catalog requires reconciliation.");
      for(const p of expected){const e=enrollmentByPerson.get(p.personId),g=byPerson.get(p.personId);
        if(!e||e.registrationId!==p.registrationId||!g){p.missing.push({offeringId,subjectId:o.subjectId,subjectName:String(subject.name||"Subject")});continue;}
        p.grades.push({offeringId,subjectId:o.subjectId,subjectName:String(subject.name||"Subject"),finalGrade:g.finalGrade,revision:head.revision});
      }
    }
    const conductDocs=await Promise.all([...people.keys()].map(p=>get("academic_deliberations/"+sessionId+"/conduct_consolidations/"+p)));
    const conductByPerson=new Map([...people.keys()].map((p,i)=>[p,conductDocs[i]]));
    const students=[...people.values()].sort((a,b)=>a.personId.localeCompare(b.personId)).map(p=>{
      p.grades.sort((a,b)=>a.offeringId.localeCompare(b.offeringId));p.missing.sort((a,b)=>a.offeringId.localeCompare(b.offeringId));
      const observed=(observations.get(p.personId)||[]).sort((a,b)=>a.actorPersonId.localeCompare(b.actorPersonId)||a.value.localeCompare(b.value));
      const attendanceSummary=attendance.students[p.personId]||null;
      const observationDigest=hash(observed.map(o=>[o.actorPersonId,o.value,o.revision,o.observation,o.note]));
      const consolidation=conductByPerson.get(p.personId);if(consolidation&&(!same(consolidation)||consolidation.sessionId!==sessionId||consolidation.personId!==p.personId))deny("data-loss","Conduct consolidation ownership requires reconciliation.");
      const countEvidence=conductAttendanceByPerson.get(p.personId)?.evidence||null;
      const conduct=consolidation?{revision:consolidation.revision,state:consolidation.state,ratings:consolidation.ratings,result:conductPolicy?consolidation.result||null:null,marks:conductPolicy?consolidation.marks||null:null,current:conductPolicy?numericCurrent(consolidation,conductPolicy,observationDigest,observed,countEvidence):conductCurrent(consolidation,observationDigest,criteria),adviserPersonId:consolidation.adviserPersonId,reason:consolidation.reason,decisionReason:consolidation.decisionReason||null}:null;
      const contextDigest=hash(attendanceContext,attendance.bindings,attendanceSummary,observationDigest,consolidation?.revision||null,consolidation?.state||null,...(countBased?[countEvidence?.digest||null]:[]));
      const awardEligibility=criteria.awards.map(award=>evaluateAward({award,grades:p.missing.length?[]:p.grades,conduct,attendance:attendanceSummary,attendanceContext,periodEndDate:term.endDate}));
      return {...p,attendance:attendanceSummary,conductAttendance:{...conductAttendanceReadiness(attendance,p.personId,term.endDate),...(countBased?{evidenceState:conductAttendanceByPerson.get(p.personId)?.state||"unavailable"}:{})},awardEligibility,contextDigest,observationDigest,conduct:leader||adviser?conduct:conduct?{state:conduct.state,current:conduct.current}:null,observations:observed.filter(o=>leader||adviser||o.actorPersonId===member.personId).map(o=>({value:o.value,observation:o.observation,note:o.note,actorPersonId:o.actorPersonId,revision:o.revision})),standing:standing(p.missing.length?[]:p.grades,criteria)};
    });
    bindings.sort((a,b)=>a.offeringId.localeCompare(b.offeringId));
    const evidenceDigest=hash(scope,criteria,awardPolicy,conductPolicy?.revision||null,bindings,students.map(p=>[p.personId,p.registrationId,p.grades.map(g=>[g.offeringId,g.revision,g.finalGrade]),p.missing.map(m=>m.offeringId)]));
    const complete=students.length>0&&students.every(p=>p.standing.complete)&&offerings.length>0;
    const stale=Boolean(row.evidenceDigest&&row.evidenceDigest!==evidenceDigest);
    const canReopenForCorrection=leader&&row.state==="closed"&&!complete&&stale&&correctionHolds.length>0;
    if(input.action==="preview_deliberation"){
      const participantPeople=leader?await Promise.all(row.participantPersonIds.map(p=>get("people/"+p))):[];
      const followUpOwners=leader?row.participantPersonIds.flatMap((p,i)=>{if(p===row.leaderPersonId)return [];const person=participantPeople[i];return active(person)&&person.kind==="staff"?[{personId:p,name:String(person.displayName||"Staff").slice(0,160)}]:[];}):[];
      const reviews=await Promise.all(students.map(p=>get("academic_deliberations/"+sessionId+"/student_reviews/"+p.personId)));
      for(let i=0;i<students.length;i++){const r=reviews[i];if(r&&(!same(r)||r.sessionId!==sessionId||r.personId!==students[i].personId))deny("data-loss","Deliberation review ownership requires reconciliation.");students[i].review=r?{decision:r.decision,conductReview:r.conductReview,awardReview:r.awardReview,awardName:r.awardName||null,followUp:r.followUp||null,reason:r.reason,current:r.evidenceDigest===evidenceDigest&&r.contextDigest===students[i].contextDigest}:null;}
      if(row.state==="closed"&&positive(row.closedRevision)&&awardPolicy){const recognitions=await Promise.all(students.map(p=>get("academic_deliberations/"+sessionId+"/award_decisions/"+hash(p.personId,row.closedRevision))));students.forEach((p,i)=>{const r=recognitions[i];if(r&&(!same(r)||r.sessionId!==sessionId||r.personId!==p.personId||r.closedRevision!==row.closedRevision||r.policyRevision!==awardPolicy.revision))deny("data-loss","Award decision requires reconciliation.");p.awardDecision=r?{state:r.state,awardName:r.awardName,revision:r.revision,reason:r.reason,current:!stale&&p.review?.current===true}:null;});}
      return {...scope,session:metadata,conductPolicy,students,followUpOwners,attendance:attendanceContext,complete,evidenceDigest,stale,canReopenForCorrection,correctionHoldCount:correctionHolds.length,canDecideAward:awardApprover&&row.state==="closed"&&!stale&&complete&&positive(row.closedRevision),canLead:leader,canConsolidate:adviser&&!leader&&writable(row,now)&&!stale&&criteria.conductScale.length>0,canApproveConduct:leader&&writable(row,now)&&!stale&&criteria.conductScale.length>0,canObserve:writable(row,now)&&!stale&&(conductPolicy?conductPolicy.rubric.criteria.some(c=>c.kind==="observed_indicators"):criteria.conductValues.length>0),canReview:leader&&writable(row,now)&&!stale&&complete};
    }
    if(input.action==="decide_academic_award"){
      if(!awardApprover||row.state!=="closed"||stale||!complete||!positive(row.closedRevision)||input.expectedRevision!==row.revision||input.expectedEvidenceDigest!==evidenceDigest||input.confirmReviewed!==true||!people.has(input.personId)||!["approve","reject"].includes(input.decision)||reason.length<8||reason.length>500)deny("failed-precondition","Review the closed session as its independent policy-designated award approver.");
      const p=students.find(x=>x.personId===input.personId),closure=(await tx.get(ref.collection("closures").doc(String(row.closedRevision)))).data(),binding=closedBinding(closure,scope,p.personId,p.registrationId,sessionId,row.closedRevision);
      if(!binding||closure.awardPolicyRevision!==awardPolicy.revision||closure.evidenceDigest!==evidenceDigest||binding.contextDigest!==p.contextDigest||input.expectedContextDigest!==p.contextDigest)deny("failed-precondition","Closed award evidence changed. Reconcile the session.");
      const review=(await tx.get(ref.collection("student_reviews").doc(p.personId).collection("revisions").doc(String(binding.reviewRevision)))).data();
      if(!review||!same(review)||review.personId!==p.personId||review.sessionId!==sessionId||review.revision!==binding.reviewRevision||review.contextDigest!==binding.contextDigest||review.evidenceDigest!==closure.evidenceDigest||review.reviewedByPersonId!==closure.closedByPersonId||review.reviewedByPersonId===member.personId||review.awardReview!=="academic_eligibility_confirmed"||review.awardName!==input.awardName)deny("failed-precondition","Select the independently nominated award from the closed review.");
      if(input.decision==="approve"&&!p.awardEligibility.some(a=>a.name===review.awardName&&a.eligible))deny("failed-precondition","The complete school award requirements are not satisfied.");
      if(review.followUp){const resolved=(await tx.get(ref.collection("student_reviews").doc(p.personId).collection("follow_up_resolutions").doc(String(review.revision)))).data();if(input.decision==="approve"&&(!resolved||!same(resolved)||resolved.sessionId!==sessionId||resolved.personId!==p.personId||resolved.reviewRevision!==review.revision||resolved.state!=="resolved"))deny("failed-precondition","Resolve outstanding deliberation follow-up before award approval.");}
      const released=await Promise.all(binding.gradeBindings.map(async g=>{const [head,gradeRow]=await Promise.all([get("class_record_finalizations/"+g.offeringId),get("class_record_period_grades/"+hash(g.offeringId,p.personId)+"/revisions/"+g.revision)]);const corrected=head?.officialRecording?.origin==="approved_grade_correction";const [header,receipt]=corrected?await Promise.all([get("class_record_finalizations/"+g.offeringId+"/revisions/"+g.revision),get("class_record_finalizations/"+g.offeringId+"/corrected_releases/"+g.revision)]):[null,null];return releaseMatches(head,gradeRow,g,scope,p.personId,header,receipt);}));
      if(input.decision==="approve"&&released.some(x=>!x))deny("failed-precondition","The exact official grades must be released and free of reconciliation holds.");
      const decisionRef=ref.collection("award_decisions").doc(hash(p.personId,row.closedRevision)),prior=(await tx.get(decisionRef)).data();
      if(prior||input.expectedAwardRevision!==0)deny("failed-precondition","An award decision already exists for this closed revision.");
      const revision=row.revision+1,stamp=FieldValue.serverTimestamp(),record={...scope,sessionId,personId:p.personId,registrationId:p.registrationId,closedRevision:row.closedRevision,reviewRevision:review.revision,policyRevision:awardPolicy.revision,evidenceDigest,contextDigest:p.contextDigest,awardName:review.awardName,state:input.decision==="approve"?"approved_for_recognition":"rejected",revision,decidedByPersonId:member.personId,reason,createdAt:stamp};
      tx.create(decisionRef,record);tx.update(ref,{revision,updatedAt:stamp});const event={...scope,sessionId,personId:p.personId,closedRevision:row.closedRevision,policyRevision:awardPolicy.revision,revision,action:"academic_award_"+record.state,workflow:"academic_awards",auditSchemaVersion:1,actorPersonId:member.personId,actorUid:ctx.uid,createdAt:stamp};tx.create(ref.collection("events").doc(String(revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);return {...scope,sessionId,revision,state:record.state};
    }
    if(["submit_conduct_consolidation","decide_conduct_consolidation"].includes(input.action)){
      if(!writable(row,now)||stale||input.expectedRevision!==row.revision||input.expectedEvidenceDigest!==evidenceDigest||input.confirmReviewed!==true||!people.has(input.personId))deny("failed-precondition","Review the current open session and student evidence.");
      const p=students.find(s=>s.personId===input.personId),prior=conductByPerson.get(p.personId),revision=row.revision+1;
      const countEvidence=conductAttendanceByPerson.get(p.personId)?.evidence||null;
      if(countBased&&(!countEvidence||input.expectedContextDigest!==p.contextDigest))deny("failed-precondition","Refresh verified full-period attendance and placement evidence before conduct review.");
      if(input.expectedObservationDigest!==p.observationDigest||input.expectedConductRevision!==(prior?.revision||0))deny("failed-precondition","Conduct evidence or review revision changed.");
      let next;
      if(input.action==="submit_conduct_consolidation"){
        if(!adviser||leader||(prior&&(conductPolicy?numericCurrent(prior,conductPolicy,p.observationDigest,observations.get(p.personId)||[],countEvidence):conductCurrent(prior,p.observationDigest,criteria))&&prior.state!=="returned"))deny("permission-denied","Only the designated adviser may submit a new or returned/stale consolidation.");
        next={...(conductPolicy?{...numericResult(conductPolicy,input.marks,observations.get(p.personId)||[],countEvidence),reason}:normalizeConsolidation(input,criteria,observations.get(p.personId)||[])),state:"submitted",adviserPersonId:member.personId,approvedByPersonId:null,decisionReason:null};
      }else{if(!leader)deny("permission-denied","Only the appointed independent leader may decide conduct consolidation.");const priorAdviser=prior&&id(prior.adviserPersonId)?await get("people/"+prior.adviserPersonId):null;if(!active(priorAdviser)||priorAdviser.kind!=="staff"||activeAdvisers.length!==1||activeAdvisers[0].data().teacherUid!==priorAdviser.authUid||!row.participantPersonIds.includes(prior.adviserPersonId)||!await authority(prior.adviserPersonId))deny("failed-precondition","The submitting adviser appointment requires reconciliation.");if(conductPolicy){if(!numericCurrent(prior,conductPolicy,p.observationDigest,observations.get(p.personId)||[],countEvidence)||prior.state!=="submitted"||prior.adviserPersonId===member.personId||!["approve","return"].includes(input.decision)||reason.length<8||reason.length>500)deny("failed-precondition","Review the current computed conduct submission as its independent leader.");next={...prior,state:input.decision==="approve"?"approved":"returned",approvedByPersonId:input.decision==="approve"?member.personId:null,decisionReason:reason,decidedByPersonId:member.personId};}else next={...prior,...conductDecision(prior,member.personId,input.decision,reason,p.observationDigest,criteria)};}
      if(reason.length<8||reason.length>500)deny("invalid-argument","Document the conduct review rationale.");
      const stamp=FieldValue.serverTimestamp(),cRef=ref.collection("conduct_consolidations").doc(p.personId),record={...scope,...next,sessionId,personId:p.personId,revision,observationDigest:p.observationDigest,updatedAt:stamp};
      tx.set(cRef,record);tx.create(cRef.collection("revisions").doc(String(revision)),record);tx.update(ref,{revision,updatedAt:stamp});const event={...scope,sessionId,personId:p.personId,revision,action:"academic_deliberation_conduct_"+record.state,workflow:"academic_deliberation",auditSchemaVersion:1,actorPersonId:member.personId,actorUid:ctx.uid,createdAt:stamp};tx.create(ref.collection("events").doc(String(revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);return {...scope,sessionId,revision,state:record.state};
    }
    if(input.action==="save_deliberation_observation"){
      if(!writable(row,now)||stale||input.expectedRevision!==row.revision||input.expectedEvidenceDigest!==evidenceDigest||input.confirmReviewed!==true||!people.has(input.personId))deny("failed-precondition","Review the current student and open session.");
      const observation=normalizeObservation(input,criteria),p=students.find(s=>s.personId===input.personId);
      if(conductPolicy&&!conductPolicy.rubric.criteria.some(c=>c.kind==="observed_indicators"&&c.label===observation.value))deny("invalid-argument","Attendance criteria use verified register evidence, not manual observations.");
      if(input.expectedContextDigest!==p.contextDigest)deny("failed-precondition","Student review context changed.");
      if(!leader){const [grants,advisers]=await Promise.all([tx.get(db.collection(prefix+"staff_assignments").where("teacherUid","==",ctx.uid).limit(201)),tx.get(db.collection(prefix+"section_advisers").where("sectionId","==",sectionId).limit(101))]);if(grants.size>200||advisers.size>100)deny("resource-exhausted","Staff assignment review requires reconciliation.");const allowed=advisers.docs.some(d=>{const a=d.data();return active(a)&&a.teacherUid===ctx.uid&&a.sectionId===sectionId&&a.yearId===yearId;})||grants.docs.some(d=>{const a=d.data();return active(a)&&a.teacherUid===ctx.uid&&p.grades.some(g=>g.offeringId===a.offeringId);});if(!allowed)deny("permission-denied","Observation requires an exact student teaching or adviser assignment.");}
      const revision=row.revision+1,stamp=FieldValue.serverTimestamp(),key=hash(p.personId,member.personId,observation.value),oRef=ref.collection("observations").doc(key),record={...scope,sessionId,personId:p.personId,actorPersonId:member.personId,revision,...observation,updatedAt:stamp};
      tx.set(oRef,record);tx.create(oRef.collection("revisions").doc(String(revision)),record);tx.update(ref,{revision,updatedAt:stamp});
      const event={...scope,sessionId,revision,personId:p.personId,actorPersonId:member.personId,actorUid:ctx.uid,action:"academic_deliberation_observation_saved",workflow:"academic_deliberation",auditSchemaVersion:1,createdAt:stamp};tx.create(ref.collection("events").doc(String(revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);
      return {...scope,sessionId,revision,state:row.state};
    }
    if(!leader||input.expectedRevision!==row.revision||input.confirmReviewed!==true||input.expectedEvidenceDigest!==evidenceDigest)deny("failed-precondition","Review the exact session and current evidence as its appointed leader.");
    if(input.action==="reopen_deliberation"&&canReopenForCorrection){
      if(reason.length<8||reason.length>500||!Number.isSafeInteger(input.closesAt)||input.closesAt<=now||input.closesAt>now+31*86400000)
        deny("invalid-argument","Document the correction hold and choose a new review deadline.");
      const revision=row.revision+1,stamp=FieldValue.serverTimestamp();
      // Retain the previous evidence digest and bindings so the reopened session
      // stays stale until a complete, explicitly reconciled snapshot exists.
      tx.update(ref,{state:"open",revision,opensAt:now,closesAt:input.closesAt,updatedAt:stamp});
      const event={...scope,sessionId,revision,action:"academic_deliberation_reopened_for_correction",workflow:"academic_deliberation",auditSchemaVersion:1,
        actorUid:ctx.uid,actorPersonId:member.personId,reason,previousClosedRevision:row.closedRevision,
        previousEvidenceDigest:row.evidenceDigest,observedEvidenceDigest:evidenceDigest,correctionHolds,createdAt:stamp};
      tx.create(ref.collection("events").doc(String(revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);
      return {...scope,sessionId,revision,state:"open",correctionReconciliationPending:true};
    }
    if(!complete)deny("failed-precondition","Resolve incomplete or inconsistent official grades before recording deliberation decisions.");
    if(stale&&!["reopen_deliberation","reconcile_deliberation"].includes(input.action))deny("failed-precondition","Evidence changed. The current session requires reviewed reconciliation.");
    if(reason.length<8||reason.length>500)deny("invalid-argument","Document the deliberation decision.");
    const revision=row.revision+1,stamp=FieldValue.serverTimestamp(),event={...scope,sessionId,revision,actorUid:ctx.uid,actorPersonId:member.personId,evidenceDigest,reason,createdAt:stamp};
    const append=(action,extra={})=>{const record={...event,action,workflow:"academic_deliberation",auditSchemaVersion:1,...extra};tx.create(ref.collection("events").doc(String(revision)),record);tx.create(db.collection(prefix+"class_record_audit").doc(),record);};
    if(input.action==="reconcile_deliberation"){
      if(row.state!=="open"||!stale||!Number.isSafeInteger(input.closesAt)||input.closesAt<=now||input.closesAt>now+31*86400000)deny("failed-precondition","Review stale evidence and choose a new review deadline.");
      tx.update(ref,{revision,evidenceDigest,bindings,opensAt:now,closesAt:input.closesAt,updatedAt:stamp});append("academic_deliberation_reconciled",{previousEvidenceDigest:row.evidenceDigest,bindings,studentCount:students.length});return {...scope,sessionId,revision,state:row.state};
    }
    if(input.action==="review_deliberation_student"){
      if(!writable(row,now)||stale||!decisions.has(input.decision)||!people.has(input.personId)||!["not_reviewed","reviewed","follow_up_required"].includes(input.conductReview))deny("failed-precondition","The current review window, student or decision is unavailable.");
      const p=students.find(x=>x.personId===input.personId);
      if(input.expectedContextDigest!==p.contextDigest)deny("failed-precondition","Student attendance or observation context changed. Review again.");
      if(criteria.conductScale.length&&input.conductReview==="reviewed"&&(!p.conduct?.current||p.conduct.state!=="approved"))deny("failed-precondition","A current independent conduct approval is required before marking conduct reviewed.");
      const {awardReview,awardName}=normalizeAwardDecision(input,p);
      if(awardPolicy&&awardReview==="academic_eligibility_confirmed"&&!p.awardEligibility.some(a=>a.name===awardName&&a.eligible))deny("failed-precondition","Resolve the complete school award eligibility requirements before nominating this student.");
      const reviewRef=ref.collection("student_reviews").doc(p.personId),previous=(await tx.get(reviewRef)).data();
      if(previous&&(!same(previous)||previous.sessionId!==sessionId||previous.personId!==p.personId||!positive(previous.revision)))deny("data-loss","Previous review ownership requires reconciliation.");
      if(previous?.followUp){const resolution=(await tx.get(reviewRef.collection("follow_up_resolutions").doc(String(previous.revision)))).data();if(!resolution||!same(resolution)||resolution.sessionId!==sessionId||resolution.personId!==p.personId||resolution.reviewRevision!==previous.revision||resolution.ownerPersonId!==previous.followUp.ownerPersonId||resolution.state!=="resolved")deny("failed-precondition","Resolve the previous assigned follow-up before replacing this review.");}
      const followUp=normalizeFollowUp(input,p,row.participantPersonIds.filter(id=>id!==row.leaderPersonId),now);
      if(followUp&&!await authority(followUp.ownerPersonId,followUp.ownerPersonId===row.leaderPersonId))deny("failed-precondition","The follow-up owner no longer has session authority.");
      const review={...scope,sessionId,personId:p.personId,revision,evidenceDigest,contextDigest:p.contextDigest,attendance:p.attendance,conductRevision:p.conduct?.current&&p.conduct.state==="approved"?p.conduct.revision:null,decision:input.decision,conductReview:input.conductReview,awardReview,awardName,followUp,reason,reviewedByPersonId:member.personId,reviewedAt:stamp};
      tx.set(ref.collection("student_reviews").doc(p.personId),review);
      tx.create(ref.collection("student_reviews").doc(p.personId).collection("revisions").doc(String(revision)),review);
      tx.update(ref,{revision,updatedAt:stamp});append("academic_deliberation_student_reviewed",{personId:p.personId,decision:input.decision,conductReview:input.conductReview,awardReview,followUpRequired:Boolean(followUp)});
      return {...scope,sessionId,revision,state:row.state};
    }
    const state=sessionTransition(row,input.action,now,reason);
    let closure=null;
    if(input.action==="close_deliberation"){
      if(stale)deny("failed-precondition","Evidence changed; a reviewed reconciliation is required.");
      const reviews=await Promise.all(students.map(p=>get("academic_deliberations/"+sessionId+"/student_reviews/"+p.personId)));
      if(reviews.some((r,i)=>!same(r)||r.sessionId!==sessionId||r.personId!==students[i].personId||!positive(r.revision)||r.evidenceDigest!==evidenceDigest||r.contextDigest!==students[i].contextDigest||!decisions.has(r.decision)))deny("failed-precondition","Every student needs a current reviewed outcome before closing.");
      closure={...scope,sessionId,revision,evidenceDigest,awardPolicyRevision:awardPolicy?.revision||null,conductPolicyRevision:conductPolicy?.revision||null,closedByPersonId:member.personId,closedAt:stamp,attendanceContext,attendanceBindings:attendance.bindings,studentBindings:students.map((p,i)=>({personId:p.personId,registrationId:p.registrationId,reviewRevision:reviews[i].revision,contextDigest:p.contextDigest,conductRevision:reviews[i].conductRevision||null,...(countBased&&reviews[i].conductRevision?{conductAttendanceDigest:conductAttendanceByPerson.get(p.personId)?.evidence?.digest||null}:{}),gradeBindings:p.grades.map(g=>({offeringId:g.offeringId,revision:g.revision,subjectId:g.subjectId,sourceDigest:bindings.find(b=>b.offeringId===g.offeringId&&b.revision===g.revision)?.sourceDigest||null}))}))};
    }
    if(input.action==="reopen_deliberation"&&(!Number.isSafeInteger(input.closesAt)||input.closesAt<=now||input.closesAt>now+31*86400000))deny("invalid-argument","Choose a new review deadline.");
    if(closure)tx.create(ref.collection("closures").doc(String(revision)),closure);
    tx.update(ref,{state,revision,evidenceDigest,bindings,...(closure?{closedRevision:revision}:{}),...(input.action==="reopen_deliberation"?{opensAt:now,closesAt:input.closesAt}:{}),updatedAt:stamp});
    append("academic_deliberation_"+(state==="closed"?"closed":input.action==="reopen_deliberation"?"reopened":"opened"),{studentCount:students.length,previousState:row.state,state,bindings});
    return {...scope,sessionId,revision,state};
  });
}
module.exports={actions,correctionReopenBinding,normalizeCriteria,normalizeObservation,normalizeAwardDecision,normalizeFollowUp,standing,sessionTransition,writable,deliberationOperation};
