"use strict";
// Registrar working context from immutable closed-session references. No official
// form, award issuance, conduct publication or duplicated grade computation.
const {createHash}=require("node:crypto");
const {releasedComputationEvidenceMatches}=require("./school-grade-computation-evidence.js");
const {correctedReleaseMatches}=require("./school-corrected-release-evidence.js");
const {TenantAccessError}=require("./tenant-access.js");
const {readPinnedPolicy,equal,countBasedEnabled}=require("./school-conduct-policy.js");
const {readFullPeriodPlacement,attendanceEvidence,validAttendanceEvidence}=require("./school-conduct-attendance-evidence.js");
const {readDeliberationAttendance}=require("./school-deliberation-attendance.js");
const {calculateNumericConduct}=require("./school-numeric-conduct-rubric.js");
const hash=(...v)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const positive=v=>Number.isSafeInteger(v)&&v>0;
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const offeringId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,330}$/.test(v)&&!/^__.*__$/.test(v);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function closedBinding(closure,scope,personId,registrationId,sessionId,revision){
 if(!closure||Object.keys(scope).some(k=>closure[k]!==scope[k])||closure.sessionId!==sessionId||closure.revision!==revision||!positive(revision)||!Array.isArray(closure.studentBindings)||closure.studentBindings.length>100)return null;
 const matches=closure.studentBindings.filter(b=>b.personId===personId&&b.registrationId===registrationId);
 if(matches.length!==1)return null;const b=matches[0];
 if(!positive(b.reviewRevision)||typeof b.contextDigest!=="string"||!b.contextDigest||!Array.isArray(b.gradeBindings)||!b.gradeBindings.length||b.gradeBindings.length>20||new Set(b.gradeBindings.map(g=>g.offeringId)).size!==b.gradeBindings.length||b.gradeBindings.some(g=>!offeringId(g.offeringId)||!id(g.subjectId)||!positive(g.revision)||typeof g.sourceDigest!=="string"||!g.sourceDigest))return null;
 return b;
}
function releaseMatches(head,grade,binding,scope,personId,header=null,receipt=null){
 if(head?.officialRecording?.origin==="approved_grade_correction"||Object.hasOwn(head||{},"correctedReleaseDigest")){
   if(!correctedReleaseMatches({head,header,grade,receipt,scope:{...scope,offeringId:binding.offeringId,subjectId:binding.subjectId}}))return false;
 }
 return Boolean(head&&grade&&head.schoolId===scope.schoolId&&head.offeringId===binding.offeringId&&head.revision===binding.revision&&head.releasedRevision===binding.revision&&!head.academicRecordReview&&head.officialRecording?.finalizationRevision===binding.revision&&head.officialRecording?.schoolId===scope.schoolId&&head.officialRecording?.offeringId===binding.offeringId&&head.officialRecording?.sourceDigest===head.sourceDigest&&head.sourceDigest===binding.sourceDigest&&grade.schoolId===scope.schoolId&&grade.personId===personId&&grade.offeringId===binding.offeringId&&grade.subjectId===binding.subjectId&&grade.yearId===scope.yearId&&grade.termId===scope.termId&&grade.sectionId===scope.sectionId&&grade.finalizationRevision===binding.revision&&grade.sourceDigest===head.sourceDigest&&grade.status==="finalized"&&Number.isInteger(grade.finalGrade)&&grade.finalGrade>=0&&grade.finalGrade<=100);
}
async function readDeliberationRecordContext({db,ctx,personId,registrations,environment=process.env,tx=null}){
 if(environment.ADMINERVA_ENABLE_DELIBERATION!=="true"||ctx.platformOverride||!ctx.roles?.includes("registrar"))return [];
 const prefix="schools/"+ctx.schoolId+"/";
 if(!id(personId)||!Array.isArray(registrations)||registrations.length>100)deny("invalid-argument","Select the exact student registration history.");
 const readContext=async tx=>{
  const get=async p=>(await tx.get(db.doc(prefix+p))).data(),school=(await tx.get(db.doc("platform_schools/"+ctx.schoolId))).data(),member=await get("memberships/"+ctx.uid);
  if(!["active","pilot"].includes(school?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!member.roles?.includes("registrar")||!id(member.personId))deny("permission-denied","Actual Registrar access required.");
  const staff=await get("people/"+member.personId),student=await get("people/"+personId);
  if(staff?.schoolId!==ctx.schoolId||staff.kind!=="staff"||staff.status!=="active"||staff.authUid!==ctx.uid||student?.schoolId!==ctx.schoolId||student.kind!=="student")deny("permission-denied","Linked Registrar and student identity required.");
  const rows=[];
  for(const registrationId of [...new Set(registrations)]){
   if(!id(registrationId))deny("data-loss","Registration identity requires reconciliation.");
   const reg=await get("student_registrations/"+registrationId);
   if(!reg||reg.schoolId!==ctx.schoolId||reg.personId!==personId||![reg.yearId,reg.programId,reg.termId,reg.sectionId].every(id))deny("data-loss","Registration scope requires reconciliation.");
   const scope={schoolId:ctx.schoolId,yearId:reg.yearId,programId:reg.programId,termId:reg.termId,sectionId:reg.sectionId},sessionId=hash(reg.yearId,reg.programId,reg.termId,reg.sectionId),path="academic_deliberations/"+sessionId;
   const session=await get(path);if(!session)continue;
   if(session.sessionId!==sessionId||Object.keys(scope).some(k=>session[k]!==scope[k]))deny("data-loss","Deliberation session scope requires reconciliation.");
   const base={registrationId,...scope,sessionId};
   if(session.state!=="closed"||!positive(session.closedRevision)){rows.push({...base,state:"session_not_closed"});continue;}
   const closure=await get(path+"/closures/"+session.closedRevision),binding=closedBinding(closure,scope,personId,registrationId,sessionId,session.closedRevision);
   if(!binding||typeof session.evidenceDigest!=="string"||!session.evidenceDigest||session.evidenceDigest!==closure.evidenceDigest){rows.push({...base,state:"closed_evidence_unavailable"});continue;}
   const review=await get(path+"/student_reviews/"+personId+"/revisions/"+binding.reviewRevision);
   if(!review||Object.keys(scope).some(k=>review[k]!==scope[k])||review.sessionId!==sessionId||review.personId!==personId||review.revision!==binding.reviewRevision||review.contextDigest!==binding.contextDigest||review.evidenceDigest!==closure.evidenceDigest||review.conductRevision!==binding.conductRevision){rows.push({...base,state:"closed_evidence_unavailable"});continue;}
   const matches=await Promise.all(binding.gradeBindings.map(async g=>{const [head,grade,header]=await Promise.all([get("class_record_finalizations/"+g.offeringId),get("class_record_period_grades/"+hash(g.offeringId,personId)+"/revisions/"+g.revision),get("class_record_finalizations/"+g.offeringId+"/revisions/"+g.revision)]);const receipt=head?.officialRecording?.origin==="approved_grade_correction"?await get("class_record_finalizations/"+g.offeringId+"/corrected_releases/"+g.revision):null;return releaseMatches(head,grade,g,scope,personId,header,receipt)&&header?.schoolId===scope.schoolId&&header.offeringId===g.offeringId&&header.revision===g.revision&&header.sourceDigest===g.sourceDigest&&header.status==="finalized"&&["yearId","termId","sectionId"].every(k=>header[k]===scope[k])&&header.subjectId===g.subjectId&&Array.isArray(header.personIds)&&header.personIds.filter(id=>id===personId).length===1&&releasedComputationEvidenceMatches(header,grade,head)&&head.officialRecording?.computationEvidenceDigest===header.computationEvidence?.digest;}));
   if(matches.some(m=>!m)){rows.push({...base,state:"grade_release_or_reconciliation_required",closedRevision:session.closedRevision});continue;}
   let conduct=null;
   if(positive(binding.conductRevision)){
    const c=await get(path+"/conduct_consolidations/"+personId+"/revisions/"+binding.conductRevision);
    if(!c||Object.keys(scope).some(k=>c[k]!==scope[k])||c.sessionId!==sessionId||c.personId!==personId||c.revision!==binding.conductRevision||c.state!=="approved"||!id(c.approvedByPersonId)||!id(c.adviserPersonId)||c.adviserPersonId===c.approvedByPersonId||!Array.isArray(c.ratings)||c.ratings.length>12||c.ratings.some(r=>typeof r.value!=="string"||typeof r.rating!=="string")){rows.push({...base,state:"conduct_evidence_unavailable"});continue;}
    conduct={revision:c.revision,ratings:c.ratings.map(r=>({value:r.value,rating:r.rating}))};
    if(session.conductPolicyRevision!=null){
     const policy=await readPinnedPolicy({db,tx,prefix,scope:{schoolId:scope.schoolId,yearId:scope.yearId,programId:scope.programId,termId:scope.termId},revision:session.conductPolicyRevision});
     if(closure.conductPolicyRevision!==policy.revision||c.policyRevision!==policy.revision){rows.push({...base,state:"conduct_evidence_unavailable"});continue;}
     let counts={};
     if(policy.rubric.criteria.some(r=>r.kind==="verified_count")){
      if(!countBasedEnabled(environment)||!validAttendanceEvidence(c.attendanceEvidence,scope,personId,registrationId,policy)||binding.conductAttendanceDigest!==c.attendanceEvidence.digest){rows.push({...base,state:"conduct_attendance_reconciliation_required"});continue;}
      const [year,term]=await Promise.all([get("academic_years/"+scope.yearId),get("terms/"+scope.termId)]);
      if(year?.schoolId!==scope.schoolId||term?.schoolId!==scope.schoolId||term?.yearId!==scope.yearId||term?.programId!==scope.programId){rows.push({...base,state:"conduct_attendance_reconciliation_required"});continue;}
      const source=await readDeliberationAttendance({db,tx,prefix,scope,year,term,personIds:[personId]});
      const placement=await readFullPeriodPlacement({db,tx,prefix,scope,personId,registrationId,registration:reg,term,year,timezone:source.timezone});
      let evidence;
      try{evidence=attendanceEvidence({scope,personId,registrationId,policy,placement,attendance:source,periodEndDate:term.endDate});}catch(error){if(!(error instanceof TenantAccessError)||error.code!=="failed-precondition")throw error;}
      if(!evidence||!equal(evidence,c.attendanceEvidence)){rows.push({...base,state:"conduct_attendance_reconciliation_required"});continue;}
      counts=evidence.counts;
     }else if(c.attendanceEvidence!=null||binding.conductAttendanceDigest!=null){rows.push({...base,state:"conduct_evidence_unavailable"});continue;}
     const result=calculateNumericConduct(policy.rubric,{observations:c.marks,counts});
     if(!result.complete||!equal(result,c.result)||!equal(c.ratings,[{value:"Overall conduct",rating:result.letter}])){rows.push({...base,state:"conduct_evidence_unavailable"});continue;}
     conduct={...conduct,policyRevision:policy.revision,grade:result.grade,letter:result.letter,totalScore:result.totalScore,maximumScore:result.maximumScore};
    }else if(c.policyRevision!=null||c.result!=null){rows.push({...base,state:"conduct_evidence_unavailable"});continue;}
   }
   const attendance=review.attendance?Object.fromEntries(["present","late","absent","excused","unmarked","notOnSavedRoster"].map(k=>[k,Number.isSafeInteger(review.attendance[k])&&review.attendance[k]>=0?review.attendance[k]:null])):null;
   let awardDecision=null;
   if(session.awardPolicy&&review.awardReview==="academic_eligibility_confirmed"){
    const policy=session.awardPolicy,decision=await get(path+"/award_decisions/"+hash(personId,session.closedRevision));
    if(decision){
     if(Object.keys(scope).some(k=>decision[k]!==scope[k])||decision.sessionId!==sessionId||decision.personId!==personId||decision.registrationId!==registrationId||decision.closedRevision!==session.closedRevision||decision.reviewRevision!==review.revision||decision.policyRevision!==policy.revision||closure.awardPolicyRevision!==policy.revision||decision.evidenceDigest!==closure.evidenceDigest||decision.contextDigest!==binding.contextDigest||decision.awardName!==review.awardName||decision.decidedByPersonId!==policy.approverPersonId||decision.decidedByPersonId===review.reviewedByPersonId||!positive(decision.revision)||!["approved_for_recognition","rejected"].includes(decision.state))awardDecision={state:"award_evidence_unavailable"};
     else awardDecision={state:decision.state,awardName:decision.awardName,policyRevision:decision.policyRevision,revision:decision.revision,issued:false};
    }
   }
   rows.push({...base,state:"closed_review_context",closedRevision:session.closedRevision,reviewRevision:review.revision,attendance,attendanceThrough:closure.attendanceContext?.through||null,attendanceCoverage:closure.attendanceContext?.coverage||null,attendanceEvidenceState:"historical_closed_review",conduct,academicAwardCandidate:review.awardReview==="academic_eligibility_confirmed"?review.awardName||null:null,awardDecision,officialForm:false});
  }
  return rows;
 };
 // A caller preparing or recording an academic packet can reuse its exact
 // transaction snapshot rather than opening an independent evidence read.
 return tx?readContext(tx):db.runTransaction(readContext,{readOnly:true});
}
module.exports={closedBinding,releaseMatches,readDeliberationRecordContext};
