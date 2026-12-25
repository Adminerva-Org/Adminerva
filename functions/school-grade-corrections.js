"use strict";
// One correction case per official student/offering revision. The separately
// gated application supports verified manual-score and final-grade encoding corrections.
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
const {buildCorrectedReleaseReceipt,correctedReleaseMatches}=require("./school-corrected-release-evidence.js");
const {createHash}=require("node:crypto");
const {rowKey,checkId}=require("./school-academics.js");
const {TenantAccessError}=require("./tenant-access.js");
const {requireAcademicAuthority,activeAssignment}=require("./school-academic-authority.js");
const {refFor:staffAppointmentRef}=require("./staff-appointments.js");
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const categories=new Set(["calculation_encoding_error","overlooked_corrected_evidence","approved_remediation","documented_policy_correction","other"]);
const scopeKeys=["yearId","termId","programId","sectionId","subjectId"];
function normalizeProposal(input){
  const reason=typeof input.reason==="string"?input.reason.trim():"",evidenceNote=typeof input.evidenceNote==="string"?input.evidenceNote.trim():"";
  if(!categories.has(input.reasonCategory)||reason.length<8||reason.length>1000||evidenceNote.length<8||evidenceNote.length>1000||(input.columnId!==undefined&&input.columnId!==null&&input.columnId!==""&&!id(input.columnId)))
    deny("invalid-argument","Choose a reason category and explain the requested final grade correction and supporting evidence.");
  if(!Number.isSafeInteger(input.proposedFinalGrade)||input.proposedFinalGrade<0||input.proposedFinalGrade>100)
    deny("invalid-argument","Enter a proposed integer final grade from 0 to 100.");
  const columnId=input.columnId||null;
  if(!columnId&&input.proposedManualScore!==undefined&&input.proposedManualScore!==null)deny("invalid-argument","A changed source score requires an exact score column.");
  return {reasonCategory:input.reasonCategory,reason,evidenceNote,columnId,proposedFinalGrade:input.proposedFinalGrade};
}
function correctionStage(row,personId,stages){
  if(row?.state!=="submitted_for_review"||!id(personId)||!id(row.requesterPersonId)||row.requesterPersonId===personId||
    !Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.stageIndex)||row.stageIndex<0||row.stageIndex>=stages.length||
    !Array.isArray(row.reviewers)||row.reviewers.length!==row.stageIndex||new Set(row.reviewers).size!==row.reviewers.length||
    row.reviewers.some(x=>!id(x)||x===row.requesterPersonId)||row.reviewers.includes(personId))return null;
  return stages[row.stageIndex];
}
function nextCorrectionDecision(row,actor,stages,decision,reason){
  const stage=correctionStage(row,actor,stages);
  if(!stage)deny("failed-precondition","An independent current reviewer is required.");
  if(!["approve","return","reject"].includes(decision)||typeof reason!=="string"||reason.length>500||(decision!=="approve"&&reason.trim().length<8))
    deny("invalid-argument","Choose a decision and document the reason for return or rejection.");
  const approve=decision==="approve",stageIndex=row.stageIndex+(approve?1:0);
  return {revision:row.revision+1,stageIndex,reviewers:approve?[...row.reviewers,actor]:row.reviewers,
    state:approve?(stageIndex===stages.length?"approved_pending_application":"submitted_for_review"):decision==="return"?"returned_for_correction":"rejected"};
}
function caseScopeMatches(row,schoolId,offeringId,personId,revision,offering){
  return row?.schoolId===schoolId&&row.offeringId===offeringId&&row.personId===personId&&row.officialRevision===revision&&scopeKeys.every(k=>id(offering?.[k])&&row[k]===offering[k]);
}
function applicationStage(row,personId,stages){
  return row?.state==="approved_pending_application"&&id(personId)&&id(row.requesterPersonId)&&row.requesterPersonId!==personId&&
    Number.isSafeInteger(row.revision)&&row.stageIndex===stages.length&&Array.isArray(row.reviewers)&&row.reviewers.length===stages.length&&
    new Set(row.reviewers).size===stages.length&&row.reviewers.every(x=>id(x)&&x!==row.requesterPersonId)&&row.reviewers.at(-1)===personId?"application":null;
}
function applicationEnabled(policy,receipt,env=process.env){
  return env.ADMINERVA_ENABLE_OFFICIAL_GRADE_RECORDING==="true"&&env.ADMINERVA_ENABLE_GRADE_CORRECTION_APPLICATION==="true"&&
    policy?.officialRecordingEnabled===true&&receipt?.approval?.officialRecordingEnabled===true;
}
function gradeValueKey(g){
  const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
  return JSON.stringify(canonical({initialGrade:g.initialGrade,periodGrade:g.periodGrade,finalGrade:g.finalGrade,
    categoryScores:g.categoryScores,cellStatuses:g.cellStatuses,exactInitial:g.exactInitial,exactTransmutation:g.exactTransmutation}));
}
// A replacement may not add, drop, duplicate or substitute roster identities.
function sameCorrectionRoster(before,after,personId){
 if(!id(personId)||!Array.isArray(before)||!Array.isArray(after)||!before.length||before.length>100||before.length!==after.length)return false;
 const left=before.map(g=>g?.personId),right=after.map(g=>g?.personId);
 return left.every(id)&&right.every(id)&&new Set(left).size===left.length&&new Set(right).size===right.length&&left.includes(personId)&&right.every(x=>left.includes(x));
}
function planManualCorrection({inputs,snapshot,header,grades,personId,evidence,proposedManualScore,proposedFinalGrade,computePeriodSnapshot}){
  if(!snapshot.ready||snapshot.sourceDigest!==header.sourceDigest||!sameCorrectionRoster(grades,snapshot.grades,personId)||
    snapshot.grades.some(g=>!grades.some(old=>old.personId===g.personId&&gradeValueKey(old)===gradeValueKey(g))))
    deny("failed-precondition","Original official evidence changed; reconcile before proposing a manual correction.");
  if(evidence?.kind!=="manual"||typeof proposedManualScore!=="number"||!Number.isFinite(proposedManualScore)||
    proposedManualScore<0||proposedManualScore>evidence.maxPoints||proposedManualScore===evidence.score)
    deny("invalid-argument","Enter a changed manual score within its original maximum.");
  const source=inputs.manualScores.filter(g=>g.columnId===evidence.columnId&&g.personId===personId);
  if(source.length!==1||source[0].revision!==evidence.sourceRevision||source[0].score!==evidence.score||!Number.isSafeInteger(source[0].revision)||source[0].revision<1||!Number.isSafeInteger(source[0].revision+1))
    deny("failed-precondition","The exact manual score changed.");
  const nextInputs={...inputs,manualScores:inputs.manualScores.map(g=>g===source[0]?{...g,score:proposedManualScore,revision:g.revision+1}:g)};
  const next=computePeriodSnapshot(nextInputs),target=next.grades.find(g=>g.personId===personId),old=grades.find(g=>g.personId===personId);
  if(!next.ready||!sameCorrectionRoster(grades,next.grades,personId)||!old||!target||target.finalGrade!==proposedFinalGrade||target.finalGrade===old.finalGrade||
    next.grades.some(g=>g.personId!==personId&&!grades.some(prior=>prior.personId===g.personId&&gradeValueKey(prior)===gradeValueKey(g))))
    deny("failed-precondition","The proposed score does not recompute to the requested final grade or changes another student's grade.");
  return {snapshot:next,proposal:{kind:"manual",proposedManualScore,sourceDigest:next.sourceDigest,sourceRevision:source[0].revision+1}};
}
function planEncodingCorrection({snapshot,header,grades,personId,proposedFinalGrade}){
  if(!snapshot.ready||snapshot.sourceDigest!==header.sourceDigest||!sameCorrectionRoster(grades,snapshot.grades,personId))
    return null;
  const target=snapshot.grades.find(g=>g.personId===personId),prior=grades.find(g=>g.personId===personId);
  if(!target||!prior||target.finalGrade!==proposedFinalGrade||prior.finalGrade===target.finalGrade||
    gradeValueKey({...prior,finalGrade:target.finalGrade})!==gradeValueKey(target)||
    snapshot.grades.some(g=>g.personId!==personId&&!grades.some(old=>old.personId===g.personId&&gradeValueKey(old)===gradeValueKey(g))))return null;
  return {snapshot,proposal:{kind:"encoding",sourceDigest:snapshot.sourceDigest,sourceRevision:header.revision,verifiedFinalGrade:target.finalGrade}};
}
function applicationHistoryMatches(row,events,stages){
  if(!applicationStage(row,row.reviewers?.at(-1),stages)||!Number.isSafeInteger(row.proposalRevision)||row.proposalRevision<1||
    row.revision!==row.proposalRevision+stages.length||!row.applicationProposal||events.length!==stages.length+1)return false;
  const same=e=>e&&["schoolId","caseId","offeringId","personId","officialRevision","officialSourceDigest","policyRevision",...scopeKeys].every(k=>e[k]===row[k]);
  const first=events[0];
  if(!same(first)||!["academic_grade_correction_requested","academic_grade_correction_resubmitted"].includes(first.action)||
    first.revision!==row.proposalRevision||first.actorPersonId!==row.requesterPersonId||first.state!=="submitted_for_review"||
    first.originalFinalGrade!==row.originalFinalGrade||first.proposedFinalGrade!==row.proposedFinalGrade||!sameEvidence(first.evidence,row.evidence)||
    first.applicationProposal?.kind!==row.applicationProposal.kind||first.applicationProposal?.sourceDigest!==row.applicationProposal.sourceDigest||first.applicationProposal?.sourceRevision!==row.applicationProposal.sourceRevision||first.applicationProposal?.verifiedFinalGrade!==row.applicationProposal.verifiedFinalGrade||first.applicationProposal?.proposedManualScore!==row.applicationProposal.proposedManualScore||
    first.proposal?.reasonCategory!==row.reasonCategory||first.proposal?.reason!==row.reason||first.proposal?.evidenceNote!==row.evidenceNote)return false;
  return stages.every((stage,i)=>{const e=events[i+1];return same(e)&&e.action==="academic_grade_correction_decided"&&e.revision===row.proposalRevision+i+1&&
    e.stage===stage&&e.actorAuthority===stage&&e.actorPersonId===row.reviewers[i]&&e.decision==="approve"&&e.sourceStale===false&&
    e.applicationSourceDigest===row.applicationProposal.sourceDigest&&e.previousState==="submitted_for_review"&&e.state===(i===stages.length-1?"approved_pending_application":"submitted_for_review");});
}
// Applied corrections have a different immutable chain from ordinary grade submissions.
function appliedCorrectionMatches({row,head,header,priorHeader,receipt,appliedEvent,previousGrades,grades,events,stages}){
 try{
  const o=head.officialRecording,review=head.academicRecordReview,revision=row.appliedRevision,prior=row.officialRevision;
  const same=x=>x&&["schoolId","offeringId",...scopeKeys.filter(k=>k!=="programId")].every(k=>x[k]===row[k])&&(x.programId===undefined||x.programId===row.programId);
  if(![head,header,priorHeader,receipt,appliedEvent].every(same)||receipt.programId!==row.programId||appliedEvent.programId!==row.programId||row.state!=="applied"||
     !Number.isSafeInteger(prior)||prior<1||revision!==prior+1||head.revision!==revision||header.revision!==revision||priorHeader.revision!==prior||
     row.caseId!==hash(row.offeringId,row.personId,prior)||row.appliedByPersonId!==row.reviewers?.at(-1)||
     !id(row.appliedByPersonId)||!id(o?.recordedByUid)||row.revision!==row.proposalRevision+stages.length+1||
     !applicationHistoryMatches({...row,state:"approved_pending_application",revision:row.revision-1},events,stages)||
     !review||review.state!=="pending_review"||review.caseId!==row.caseId||review.personId!==row.personId||review.revision!==revision||
     head.sourceDigest!==row.appliedSourceDigest||header.sourceDigest!==row.appliedSourceDigest||priorHeader.sourceDigest!==row.officialSourceDigest||
     head.sourceDigest!==row.applicationProposal.sourceDigest||head.sheetRevision!==priorHeader.sheetRevision||header.sheetRevision!==head.sheetRevision||
     ![head.correction,header.correction].every(x=>x?.caseId===row.caseId&&x.personId===row.personId&&x.previousOfficialRevision===prior&&x.appliedRevision===revision&&x.policyRevision===row.policyRevision)||
     !o||o.origin!=="approved_grade_correction"||o.correctionCaseId!==row.caseId||o.submissionId!==hash(row.offeringId,revision)||o.finalizationRevision!==revision||o.sourceDigest!==row.appliedSourceDigest||o.recordedByPersonId!==row.appliedByPersonId||o.policyRevision!==row.policyRevision||
     receipt.state!=="officially_recorded"||receipt.revision!==1||receipt.origin!==o.origin||receipt.correctionCaseId!==row.caseId||receipt.previousSubmissionId!==hash(row.offeringId,prior)||receipt.finalizationRevision!==revision||receipt.sourceDigest!==o.sourceDigest||receipt.sheetRevision!==head.sheetRevision||receipt.studentCount!==head.studentCount||
     receipt.teacherPersonId!==row.requesterPersonId||receipt.approval?.policyRevision!==row.policyRevision||receipt.approval?.requiresShsCoordinator!==row.requiresShsCoordinator||
     receipt.approval?.officialRecordingEnabled!==true||receipt.approval?.stageIndex!==stages.length||JSON.stringify(receipt.approval?.reviewers)!==JSON.stringify(row.reviewers)||
     ["schoolId","offeringId","submissionId","finalizationRevision","sourceDigest","computationEvidenceDigest","policyRevision","recordedByPersonId","recordedByUid","origin","correctionCaseId"].some(k=>receipt.officialRecording?.[k]!==o[k])||
     appliedEvent.caseId!==row.caseId||appliedEvent.personId!==row.personId||appliedEvent.officialRevision!==prior||appliedEvent.officialSourceDigest!==row.officialSourceDigest||appliedEvent.policyRevision!==row.policyRevision||appliedEvent.action!=="academic_grade_correction_applied"||appliedEvent.state!=="applied"||appliedEvent.revision!==row.revision||
     appliedEvent.actorAuthority!=="registrar"||appliedEvent.actorPersonId!==row.appliedByPersonId||appliedEvent.actorUid!==o.recordedByUid||appliedEvent.appliedRevision!==revision||appliedEvent.appliedSourceDigest!==row.appliedSourceDigest||appliedEvent.originalFinalGrade!==row.originalFinalGrade||appliedEvent.correctedFinalGrade!==row.proposedFinalGrade||appliedEvent.academicRecordReviewRequired!==true||
     appliedEvent.previousReleasedRevision!==(head.releasedRevision??0)||![0,prior].includes(appliedEvent.previousReleasedRevision)||appliedEvent.applicationKind!==row.applicationProposal.kind||
     !sameCorrectionRoster(previousGrades,grades,row.personId)||header.studentCount!==grades.length||priorHeader.studentCount!==grades.length||
     !sameCorrectionRoster(priorHeader.personIds.map(personId=>({personId})),header.personIds.map(personId=>({personId})),row.personId)||
     !sameCorrectionRoster(header.personIds.map(personId=>({personId})),grades,row.personId)||
     previousGrades.some(g=>!same(g)||g.finalizationRevision!==prior||g.sourceDigest!==priorHeader.sourceDigest)||
     grades.some(g=>!same(g)||g.finalizationRevision!==revision||g.sourceDigest!==header.sourceDigest)||
     previousGrades.find(g=>g.personId===row.personId)?.finalGrade!==row.originalFinalGrade||
     grades.find(g=>g.personId===row.personId)?.finalGrade!==row.proposedFinalGrade||row.originalFinalGrade===row.proposedFinalGrade||
     grades.some(g=>g.personId!==row.personId&&!previousGrades.some(old=>old.personId===g.personId&&gradeValueKey(old)===gradeValueKey(g))))return false;
  const manual=row.applicationProposal.kind==="manual";
  return manual?appliedEvent.rawScoresChanged===true&&appliedEvent.originalScore===row.evidence.score&&appliedEvent.correctedScore===row.applicationProposal.proposedManualScore&&appliedEvent.previousSourceRevision===row.evidence.sourceRevision&&appliedEvent.sourceRevision===row.applicationProposal.sourceRevision:
    row.applicationProposal.kind==="encoding"&&appliedEvent.rawScoresChanged===false&&row.applicationProposal.verifiedFinalGrade===row.proposedFinalGrade;
 }catch{return false;}
}
function publicCase(row,stages){
  return {caseId:row.caseId,offeringId:row.offeringId,personId:row.personId,officialRevision:row.officialRevision,revision:row.revision,state:row.state,
    originalFinalGrade:row.originalFinalGrade,proposedFinalGrade:row.proposedFinalGrade,reasonCategory:row.reasonCategory,reason:row.reason,evidenceNote:row.evidenceNote,
    evidence:row.evidence,applicationProposal:row.applicationProposal||null,appliedRevision:row.appliedRevision||null,stageIndex:row.stageIndex,stages,currentStage:row.state==="submitted_for_review"?stages[row.stageIndex]||null:row.state==="approved_pending_application"?"application":null,lastDecisionReason:row.lastDecisionReason||null};
}
async function verifyPrimary({db,tx,prefix,ctx,member,offering,offeringId}){
  if(!member.roles?.includes("teacher"))deny("permission-denied","Actual teacher authority is required.");
  const [grant,assignments]=await Promise.all([tx.get(db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId))),
    tx.get(db.collection(prefix+"staff_assignments").where("offeringId","==",offeringId).limit(21))]);
  const g=grant.data();
  if(g?.schoolId!==ctx.schoolId||g.teacherUid!==ctx.uid||g.offeringId!==offeringId||g.status!=="active"||assignments.size>=21)
    deny("permission-denied","Your current teaching assignment cannot be verified.");
  const active=[...new Set(assignments.docs.map(d=>d.data()).filter(x=>x.schoolId===ctx.schoolId&&x.offeringId===offeringId&&x.status==="active").map(x=>x.teacherUid))];
  const primary=active.includes(offering.primaryTeacherUid)?offering.primaryTeacherUid:active.length===1?active[0]:null;
  if(primary!==ctx.uid)deny("permission-denied","Only the current Primary Teacher may initiate a correction.");
}
async function currentEvidence({db,tx,prefix,ctx,offeringId,personId,header,columnId}){
  const column=header.columns?.find(c=>c.columnId===columnId&&c.archived!==true);
  if(!column||!Number.isFinite(column.maxPoints)||column.maxPoints<=0)deny("failed-precondition","Select an active column from the official revision.");
  let docs;
  if(column.kind==="manual"){
    docs=[await tx.get(db.doc(prefix+"class_record_scores/"+hash(offeringId,columnId,personId)))];
  }else if(column.kind==="assessment"&&(!column.assessmentSource||column.assessmentSource==="school")&&id(column.taskId)){
    const task=(await tx.get(db.doc(prefix+"assessments/"+column.taskId))).data();
    if(task?.schoolId!==ctx.schoolId||task.offeringId!==offeringId)deny("failed-precondition","Assessment ownership requires reconciliation.");
    const snap=await tx.get(db.collection(prefix+"student_grades").where("offeringId","==",offeringId).where("taskId","==",column.taskId).limit(201));
    if(snap.size>=201)deny("resource-exhausted","Assessment evidence exceeds correction review limits.");
    docs=snap.docs.filter(d=>d.data().taskId===column.taskId&&d.data().personId===personId&&d.data().status==="published");
  }else deny("failed-precondition","Historical assessment corrections require a dedicated evidence reconciliation workflow.");
  if(docs.length!==1||!docs[0].exists)deny("failed-precondition","A unique existing source score is required.");
  const record=docs[0].data(),score=column.kind==="manual"?record.score:record.awarded,total=column.kind==="manual"?column.maxPoints:record.total;
  if(record.schoolId!==ctx.schoolId||record.offeringId!==offeringId||record.personId!==personId||
    (column.kind==="manual"&&record.columnId!==columnId)||typeof score!=="number"||!Number.isFinite(score)||score<0||score>total||
    typeof total!=="number"||!Number.isFinite(total)||total!==column.maxPoints||!Number.isSafeInteger(record.revision)||record.revision<1)
    deny("failed-precondition","The supporting score requires reconciliation.");
  return {columnId,label:String(column.label||"Evidence").slice(0,160),kind:column.kind,taskId:column.kind==="assessment"?column.taskId:null,sourceId:docs[0].id,sourceRevision:record.revision,score,maxPoints:total};
}
function officialGradeEvidence({grade,officialRevision,sourceDigest}){
  return {kind:"official_grade",columnId:null,label:"Official final grade revision",sourceRevision:officialRevision,sourceDigest,finalGrade:grade.finalGrade};
}
function sameEvidence(a,b){return !!a&&!!b&&["columnId","kind","taskId","sourceId","sourceRevision","score","maxPoints","sourceDigest","finalGrade"].every(k=>a[k]===b[k]);}
async function correctionOperation({db,ctx,input,prefix,officialRecordingMatches,validApprovalPolicy,gradeApprovalStages,readCanonicalOfficialSources,computePeriodSnapshot,gradeSubmissionEvidenceMatches,computationEvidenceSetMatches,recordedApprovalReleaseMatches}){
  if(ctx.platformOverride)deny("permission-denied","Actual school authority is required.");
  return db.runTransaction(async tx=>{
    const [schoolDoc,memberDoc]=await Promise.all([tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(prefix+"memberships/"+ctx.uid))]);
    const member=memberDoc.data();
    if(!["active","pilot"].includes(schoolDoc.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!id(member.personId))deny("permission-denied","Active school membership required.");
    const person=(await tx.get(db.doc(prefix+"people/"+member.personId))).data();
    if(person?.schoolId!==ctx.schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==ctx.uid)deny("permission-denied","Linked staff identity required.");
    if(input.action==="list_grade_corrections"){
      const mode=input.mode==="mine"?"mine":"review",registrar=member.roles?.includes("registrar")===true;
      const appointmentRef=staffAppointmentRef(db,ctx.schoolId,member.personId);
      const [ap,au]=await Promise.all([tx.get(appointmentRef),tx.get(appointmentRef.collection("academic_approval_authority").doc("current"))]);
      const appointment=ap.data(),authority=au.data();
      const assignments=Array.isArray(authority?.assignments)?authority.assignments.filter(a=>activeAssignment({schoolId:ctx.schoolId,uid:ctx.uid,member,person,appointment,authority,kind:a.kind,scopeId:a.scopeId})):[];
      if(mode==="mine"&&!member.roles?.includes("teacher")||mode==="review"&&!registrar&&!assignments.length)return {schoolId:ctx.schoolId,eligible:false,rows:[],nextCursor:null};
      if(input.cursor!=null&&(typeof input.cursor!=="string"||!/^[a-f0-9]{64}$/.test(input.cursor)))deny("invalid-argument","Invalid correction cursor.");
      let query=db.collection(prefix+"academic_grade_corrections");
      query=(mode==="mine"?query.where("requesterPersonId","==",member.personId):query.where("state","in",registrar?["submitted_for_review","approved_pending_application","applied"]:["submitted_for_review","approved_pending_application"])).orderBy(FieldPath.documentId()).limit(26);
      if(input.cursor)query=query.startAfter(input.cursor);
      const snap=await tx.get(query),page=snap.docs.slice(0,25),rows=[];
      for(const doc of page){
        const row=doc.data();
        if(row?.schoolId!==ctx.schoolId||!id(row.personId)||!scopeKeys.every(k=>id(row[k]))||typeof row.offeringId!=="string"||!Number.isSafeInteger(row.officialRevision)||row.caseId!==doc.id||doc.id!==hash(row.offeringId,row.personId,row.officialRevision)||typeof row.requiresShsCoordinator!=="boolean")continue;
        const stages=gradeApprovalStages(row.requiresShsCoordinator),stage=correctionStage(row,member.personId,stages)||applicationStage(row,member.personId,stages)||(registrar&&row.state==="applied"?"reconciliation":null);
        if(mode==="mine"?row.requesterPersonId!==member.personId:!stage||(["registrar","application","reconciliation"].includes(stage)?!registrar:!assignments.some(a=>a.kind===stage&&a.scopeId===(stage==="sac"?row.subjectId:stage==="shs_coordinator"?row.programId:null))))continue;
        const offering=(await tx.get(db.doc(prefix+"course_offerings/"+row.offeringId))).data();
        if(offering?.schoolId!==ctx.schoolId||!caseScopeMatches(row,ctx.schoolId,row.offeringId,row.personId,row.officialRevision,offering))continue;
        if(mode==="mine"){try{await verifyPrimary({db,tx,prefix,ctx,member,offering,offeringId:row.offeringId});}catch(e){if(e.code==="permission-denied")continue;throw e;}}
        const [subject,section,grade]=await Promise.all([
          tx.get(db.doc(prefix+"subjects/"+row.subjectId)),tx.get(db.doc(prefix+"sections/"+row.sectionId)),
          tx.get(db.doc(prefix+"class_record_period_grades/"+hash(row.offeringId,row.personId)+"/revisions/"+row.officialRevision))]);
        const g=grade.data();
        if(subject.data()?.schoolId!==ctx.schoolId||section.data()?.schoolId!==ctx.schoolId||g?.schoolId!==ctx.schoolId||g.offeringId!==row.offeringId||g.personId!==row.personId||g.finalizationRevision!==row.officialRevision||g.sourceDigest!==row.officialSourceDigest)continue;
        if(mode==="review"&&stage==="reconciliation"){
          const head=(await tx.get(db.doc(prefix+"class_record_finalizations/"+row.offeringId))).data();
          if(head?.schoolId!==ctx.schoolId||head.offeringId!==row.offeringId||head.academicRecordReview?.caseId!==row.caseId||head.academicRecordReview?.revision!==row.appliedRevision)continue;
        }
        rows.push({caseId:doc.id,offeringId:row.offeringId,personId:row.personId,officialRevision:row.officialRevision,state:row.state,currentStage:mode==="review"?stage:row.state==="submitted_for_review"?stages[row.stageIndex]||null:null,reasonCategory:row.reasonCategory,
          subjectName:String(subject.data().name||"Subject").slice(0,160),sectionName:String(section.data().name||"Section").slice(0,160),studentName:String(g.studentNameSnapshot||"Student").slice(0,160)});
      }
      return {schoolId:ctx.schoolId,eligible:true,rows,nextCursor:snap.size>25?page.at(-1).id:null};
    }
    const offeringId=checkId(input.offeringId,"Course offering ID",330),personId=input.personId,officialRevision=input.officialRevision;
    if(!id(personId)||!Number.isSafeInteger(officialRevision)||officialRevision<1)deny("invalid-argument","Choose the exact student and official grade revision.");
    const caseId=hash(offeringId,personId,officialRevision),ref=db.doc(prefix+"academic_grade_corrections/"+caseId),finalRef=db.doc(prefix+"class_record_finalizations/"+offeringId);
    const [offeringDoc,headDoc,headerDoc,gradeDoc,caseDoc]=await Promise.all([
      tx.get(db.doc(prefix+"course_offerings/"+offeringId)),tx.get(finalRef),tx.get(finalRef.collection("revisions").doc(String(officialRevision))),
      tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,personId)+"/revisions/"+officialRevision)),tx.get(ref)]);
    const offering=offeringDoc.data(),head=headDoc.data(),header=headerDoc.data(),grade=gradeDoc.data(),row=caseDoc.data();
    if(["review_corrected_grade_release","release_corrected_grade"].includes(input.action)){
      const release=input.action==="release_corrected_grade";
      if(!member.roles?.includes("registrar"))deny("permission-denied","Actual Registrar membership required.");
      if(!offering||offering.schoolId!==ctx.schoolId||!caseScopeMatches(row,ctx.schoolId,offeringId,personId,officialRevision,offering)||row.state!=="applied"||
         !officialRecordingMatches(head,ctx.schoolId,offeringId)||head.gradeComputation==="exact_table_v1"||head.revision!==row.appliedRevision||head.academicRecordReview?.caseId!==caseId||
         typeof row.requiresShsCoordinator!=="boolean"||!Number.isSafeInteger(row.proposalRevision)||row.proposalRevision<1)deny("failed-precondition","Current applied correction is unavailable.");
      const stages=gradeApprovalStages(row.requiresShsCoordinator),revision=row.appliedRevision,
        currentReceiptRef=db.doc(prefix+"academic_grade_submissions/"+hash(offeringId,revision)),
        oldReceiptRef=db.doc(prefix+"academic_grade_submissions/"+hash(offeringId,officialRevision));
      const [replacementDoc,receipt,oldReceipt,appliedEvent,events,sheetDoc,sessionDoc]=await Promise.all([
        tx.get(finalRef.collection("revisions").doc(String(revision))),tx.get(currentReceiptRef),tx.get(oldReceiptRef),
        tx.get(ref.collection("events").doc(String(row.revision))),Promise.all(Array.from({length:stages.length+1},(_,i)=>tx.get(ref.collection("events").doc(String(row.proposalRevision+i))))),
        tx.get(db.doc(prefix+"class_records/"+offeringId)),
        tx.get(db.doc(prefix+"academic_deliberations/"+hash(offering.yearId,offering.programId,offering.termId,offering.sectionId)))
      ]);
      const replacement=replacementDoc.data(),originalReceipt=oldReceipt.data(),sheet=sheetDoc.data();
      if(!Array.isArray(header?.personIds)||!Array.isArray(replacement?.personIds)||!header.personIds.length||header.personIds.length>100||replacement.personIds.length>100||
         !sameCorrectionRoster(header.personIds.map(personId=>({personId})),replacement.personIds.map(personId=>({personId})),personId)||
         typeof originalReceipt?.approval?.requiresShsCoordinator!=="boolean")deny("data-loss","Original correction roster or approval receipt requires reconciliation.");
      const originalStages=gradeApprovalStages(originalReceipt.approval.requiresShsCoordinator);
      const [originalDecisions,originalRecording,previousGrades,grades,liveGrades]=await Promise.all([
        Promise.all(originalStages.map((_,i)=>tx.get(oldReceiptRef.collection("decisions").doc(String(i+2))))),
        tx.get(oldReceiptRef.collection("decisions").doc(String(originalStages.length+2))),
        Promise.all(header.personIds.map(p=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,p)+"/revisions/"+officialRevision)))),
        Promise.all(replacement.personIds.map(p=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,p)+"/revisions/"+revision)))),
        Promise.all(replacement.personIds.map(p=>tx.get(db.doc(prefix+"class_record_period_grades/"+hash(offeringId,p)))))
      ]);
      const originalHead={...header,officialRecording:originalReceipt.officialRecording,...(Object.hasOwn(originalReceipt,"submissionFreeze")?{submissionFreeze:originalReceipt.submissionFreeze}:{})},
        before=previousGrades.map(d=>d.data()),after=grades.map(d=>d.data());
      if(!recordedApprovalReleaseMatches({head:originalHead,submission:originalReceipt,decisions:originalDecisions.map(d=>d.data()),recordingEvent:originalRecording.data(),schoolId:ctx.schoolId,offeringId,offering})||
         !gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering,revision:officialRevision,sheetRevision:header.sheetRevision,sourceDigest:header.sourceDigest,head:originalHead,header,grades:before})||
         !gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering,revision,sheetRevision:replacement.sheetRevision,sourceDigest:replacement.sourceDigest,head,header:replacement,grades:after})||
         !appliedCorrectionMatches({row,head,header:replacement,priorHeader:header,receipt:receipt.data(),appliedEvent:appliedEvent.data(),previousGrades:before,grades:after,events:events.map(d=>d.data()),stages})||
         liveGrades.some((d,i)=>{const g=d.data(),expected=after[i];return !g||g.schoolId!==ctx.schoolId||g.offeringId!==offeringId||g.personId!==expected.personId||g.finalizationRevision!==revision||g.sourceDigest!==replacement.sourceDigest||gradeValueKey(g)!==gradeValueKey(expected);})||
         sheet?.schoolId!==ctx.schoolId||sheet.offeringId!==offeringId||sheet.revision!==replacement.sheetRevision)
        deny("data-loss","Applied correction and immutable grade history require reconciliation.");
      const {snapshot}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header:replacement});
      if(!snapshot.ready||snapshot.sourceDigest!==replacement.sourceDigest||!sameCorrectionRoster(after,snapshot.grades,personId)||
         snapshot.grades.some(g=>!after.some(old=>old.personId===g.personId&&gradeValueKey(old)===gradeValueKey(g))))deny("failed-precondition","Corrected computation evidence changed.");
      const session=sessionDoc.data();
      if(session&&(!scopeKeys.filter(k=>k!=="subjectId").every(k=>session[k]===offering[k])||session.schoolId!==ctx.schoolId||!["scheduled","open","closed"].includes(session.state)))deny("data-loss","Deliberation ownership requires reconciliation.");
      const blockers=[],sessionId=hash(offering.yearId,offering.programId,offering.termId,offering.sectionId);
      const policy=(await tx.get(db.doc(prefix+"academic_grade_approval_policies/"+hash(offering.programId,offering.termId)))).data();
      if(process.env.ADMINERVA_ENABLE_CORRECTED_GRADE_RELEASE!=="true"||!applicationEnabled(policy,originalReceipt))
        blockers.push("Corrected grade release rollout is disabled.");
      if(!validApprovalPolicy(policy,ctx.schoolId,offering.programId,offering.termId)||policy.revision!==row.policyRevision||
         policy.requiresShsCoordinator!==row.requiresShsCoordinator)blockers.push("Current approval policy requires reconciliation.");
      if(member.personId===row.requesterPersonId||member.personId!==row.appliedByPersonId)blockers.push("The authorized applying Registrar must complete release review.");
      if(offering.status!=="active")blockers.push("The class is no longer active.");
      if(Object.hasOwn(head,"correctedReleaseDigest"))blockers.push("Existing corrected release marker requires reconciliation.");
      if(session){
        if(session.sessionId!==sessionId||!Number.isSafeInteger(session.revision)||session.revision<1)deny("data-loss","Deliberation identity requires reconciliation.");
        if(session.state==="closed")blockers.push("The affected deliberation must first be reopened by its designated leader.");
        else if(session.closedRevision!=null){
          const reopened=await tx.get(db.collection(prefix+"academic_deliberations/"+sessionId+"/events").where("action","==","academic_deliberation_reopened_for_correction").limit(101));
          const matches=reopened.docs.map(d=>d.data()).filter(e=>e.schoolId===ctx.schoolId&&e.sessionId===sessionId&&scopeKeys.filter(k=>k!=="subjectId").every(k=>e[k]===offering[k])&&e.previousClosedRevision===session.closedRevision&&e.previousEvidenceDigest===session.evidenceDigest&&Number.isSafeInteger(e.revision)&&e.revision>session.closedRevision&&e.revision<=session.revision&&Array.isArray(e.correctionHolds)&&e.correctionHolds.some(h=>h.caseId===caseId&&h.personId===personId&&h.offeringId===offeringId&&h.previousRevision===officialRevision&&h.replacementRevision===revision));
          if(session.state!=="open"||reopened.size>=101||matches.length!==1)blockers.push("Exact correction-driven reopening evidence is required.");
        }
      }
      const deliberation=session?{sessionId,revision:session.revision,state:session.state,previousClosedRevision:session.closedRevision??null}:null;
      const releaseReceipt=buildCorrectedReleaseReceipt({row,head,header:replacement,grades:after,actorPersonId:member.personId,actorUid:ctx.uid,deliberation});
      const receiptRef=finalRef.collection("corrected_releases").doc(String(revision)),existing=await tx.get(receiptRef);
      if(existing.exists)blockers.push("An immutable corrected release receipt already exists.");
      const {academicRecordReview:hold,...releasedHead}=head;
      const candidate={...releasedHead,releasedRevision:revision,correctedReleaseDigest:releaseReceipt.digest};
      if(after.some(g=>!correctedReleaseMatches({head:candidate,header:replacement,grade:g,receipt:releaseReceipt,scope:{schoolId:ctx.schoolId,offeringId,...Object.fromEntries(scopeKeys.map(k=>[k,offering[k]]))}})))
        blockers.push("Corrected release receipt failed exact revision or roster verification.");
      if(release){
        const reason=typeof input.reason==="string"?input.reason.trim():"";
        if(blockers.length||input.confirmReviewed!==true||input.expectedReleaseDigest!==releaseReceipt.digest||reason.length<8||reason.length>500)
          deny("failed-precondition","Review the current corrected release basis and document authorization before release.");
        const now=FieldValue.serverTimestamp();
        tx.create(receiptRef,{...releaseReceipt,releasedAt:now});
        tx.update(finalRef,{releasedRevision:revision,releasedAt:now,releasedByUid:ctx.uid,correctedReleaseDigest:releaseReceipt.digest,academicRecordReview:FieldValue.delete(),updatedAt:now});
        tx.create(db.collection(prefix+"class_record_audit").doc(),{schoolId:ctx.schoolId,offeringId,...Object.fromEntries(scopeKeys.map(k=>[k,offering[k]])),action:"academic_corrected_grade_released",caseId,personId,actorUid:ctx.uid,actorPersonId:member.personId,previousReleasedRevision:releaseReceipt.previousReleasedRevision,releasedRevision:revision,sourceDigest:releaseReceipt.sourceDigest,releaseDigest:releaseReceipt.digest,reason,createdAt:now});
        return {schoolId:ctx.schoolId,offeringId,personId,caseId,releasedRevision:revision,releaseDigest:releaseReceipt.digest,state:"released"};
      }
      return {schoolId:ctx.schoolId,offeringId,personId,caseId,officialRevision,appliedRevision:revision,originalFinalGrade:row.originalFinalGrade,correctedFinalGrade:row.proposedFinalGrade,
        releasedRevision:head.releasedRevision??0,studentCount:after.length,deliberationState:session?.state||"none",
        deliberationRevision:session?.revision??null,previousClosedRevision:session?.closedRevision??null,releaseBlockers:blockers,state:"verified_pending_reconciliation",canRelease:!blockers.length,releaseDigest:blockers.length?null:releaseReceipt.digest};
    }
    if(offering?.schoolId!==ctx.schoolId||!scopeKeys.every(k=>id(offering[k]))||!officialRecordingMatches(head,ctx.schoolId,offeringId)||head.revision!==officialRevision)
      deny("failed-precondition","Current official grade revision is unavailable.");
    if(head.academicRecordReview||head.officialRecording?.origin==="approved_grade_correction"||head.gradeComputation==="exact_table_v1")
      deny("failed-precondition","A corrected or exact-computation official revision requires dedicated Registrar reconciliation before another correction.");
    const o=head.officialRecording;
    const [policyDoc,receiptDoc]=await Promise.all([tx.get(db.doc(prefix+"academic_grade_approval_policies/"+hash(offering.programId,offering.termId))),tx.get(db.doc(prefix+"academic_grade_submissions/"+o.submissionId))]);
    const policy=policyDoc.data(),receipt=receiptDoc.data();
    if(!validApprovalPolicy(policy,ctx.schoolId,offering.programId,offering.termId)||policy.revision!==o.policyRevision||receipt?.schoolId!==ctx.schoolId||receipt.offeringId!==offeringId||
      receipt.state!=="officially_recorded"||receipt.finalizationRevision!==officialRevision||receipt.sourceDigest!==head.sourceDigest||receipt.computationEvidenceDigest!==header?.computationEvidence?.digest||o.computationEvidenceDigest!==header?.computationEvidence?.digest||receipt.officialRecording?.computationEvidenceDigest!==header?.computationEvidence?.digest||receipt.approval?.policyRevision!==policy.revision||
      receipt.approval?.requiresShsCoordinator!==policy.requiresShsCoordinator||receipt.officialRecording?.recordedByPersonId!==o.recordedByPersonId||
      ![head,header,grade].every(x=>x?.schoolId===ctx.schoolId&&x.offeringId===offeringId&&["yearId","termId","sectionId","subjectId"].every(k=>x[k]===offering[k])&&x.status==="finalized"&&x.sourceDigest===head.sourceDigest)||
      header.revision!==officialRevision||!Array.isArray(header.personIds)||!header.personIds.includes(personId)||grade.personId!==personId||grade.finalizationRevision!==officialRevision||
      !Number.isSafeInteger(grade.finalGrade)||grade.finalGrade<0||grade.finalGrade>100||
      ([head,header].some(x=>x?.gradeComputation==="exact_table_v1"||x&&Object.hasOwn(x,"computationEvidence"))||Object.hasOwn(grade,"computationEvidenceDigest"))&&!computationEvidenceSetMatches?.(head,header,[grade]))
      deny("data-loss","Official grade evidence requires reconciliation.");
    const stages=gradeApprovalStages(policy.requiresShsCoordinator);
    const receiptRef=db.doc(prefix+"academic_grade_submissions/"+o.submissionId);
    const [decisions,recordingEvent]=await Promise.all([
      Promise.all(stages.map((_,i)=>tx.get(receiptRef.collection("decisions").doc(String(i+2))))),
      tx.get(receiptRef.collection("decisions").doc(String(stages.length+2)))
    ]);
    if(typeof recordedApprovalReleaseMatches!=="function"||!recordedApprovalReleaseMatches({head,submission:receipt,decisions:decisions.map(d=>d.data()),recordingEvent:recordingEvent.data(),schoolId:ctx.schoolId,offeringId,offering}))
      deny("data-loss","Original official approval, recording or submission lock requires reconciliation before grade correction.");
    const teacherAction=["get_grade_correction","submit_grade_correction","withdraw_grade_correction"].includes(input.action);
    if(teacherAction)await verifyPrimary({db,tx,prefix,ctx,member,offering,offeringId});
    if(caseDoc.exists&&(!caseScopeMatches(row,ctx.schoolId,offeringId,personId,officialRevision,offering)||row.caseId!==caseId||row.officialSourceDigest!==head.sourceDigest||row.originalFinalGrade!==grade.finalGrade||row.policyRevision!==policy.revision||row.requiresShsCoordinator!==policy.requiresShsCoordinator))
      deny("data-loss","Correction case requires reconciliation.");
    if(input.action==="get_grade_correction"){
      if(row&&row.requesterPersonId!==member.personId)deny("permission-denied","The original requester owns this case; staff handoff requires review.");
      return {schoolId:ctx.schoolId,offeringId,personId,officialRevision,originalFinalGrade:grade.finalGrade,studentName:String(grade.studentNameSnapshot||"Student"),case:row?publicCase(row,stages):null,
        columns:(header.columns||[]).filter(c=>c.archived!==true&&(c.kind==="manual"||c.kind==="assessment"&&(!c.assessmentSource||c.assessmentSource==="school"))).map(c=>({columnId:c.columnId,label:String(c.label||"Evidence").slice(0,160),kind:c.kind,maxPoints:c.maxPoints}))};
    }
    const eventBase={schoolId:ctx.schoolId,caseId,offeringId,personId,officialRevision,...Object.fromEntries(scopeKeys.map(k=>[k,offering[k]])),officialSourceDigest:head.sourceDigest,policyRevision:policy.revision};
    const audit=(action,revision,state,extra={})=>({...eventBase,action,revision,state,workflow:"academic_grade_correction",auditSchemaVersion:1,actorUid:ctx.uid,actorPersonId:member.personId,createdAt:FieldValue.serverTimestamp(),...extra});
    const append=(event)=>{tx.create(ref.collection("events").doc(String(event.revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);};
    async function correctionBasis(){
      if(!Array.isArray(header.personIds)||!header.personIds.length||header.personIds.length>100||new Set(header.personIds).size!==header.personIds.length||header.personIds.some(x=>!id(x)))deny("data-loss","Frozen roster requires reconciliation.");
      const sheet=(await tx.get(db.doc(prefix+"class_records/"+offeringId))).data();
      if(sheet?.schoolId!==ctx.schoolId||sheet.offeringId!==offeringId||sheet.revision!==header.sheetRevision)deny("failed-precondition","Official Class Record layout changed.");
      const gradeRefs=header.personIds.map(x=>db.doc(prefix+"class_record_period_grades/"+hash(offeringId,x)));
      const [priorDocs,liveDocs]=await Promise.all([Promise.all(gradeRefs.map(x=>tx.get(x.collection("revisions").doc(String(officialRevision))))),Promise.all(gradeRefs.map(x=>tx.get(x)))]);
      const grades=priorDocs.map(d=>d.data());
      if(!gradeSubmissionEvidenceMatches({schoolId:ctx.schoolId,offeringId,offering,revision:officialRevision,sheetRevision:header.sheetRevision,sourceDigest:head.sourceDigest,head,header,grades})||
        liveDocs.some((d,i)=>{const g=d.data(),old=grades[i];return !g||g.schoolId!==ctx.schoolId||g.offeringId!==offeringId||g.personId!==old.personId||g.finalizationRevision!==officialRevision||g.sourceDigest!==head.sourceDigest||g.computationEvidenceDigest!==old.computationEvidenceDigest||gradeValueKey(g)!==gradeValueKey(old);}))
        deny("data-loss","Current and immutable class grade revisions disagree.");
      const {inputs,snapshot}=await readCanonicalOfficialSources({db,tx,schoolId:ctx.schoolId,prefix,offeringId,offering,sheet,header});
      return {inputs,snapshot,grades,gradeRefs};
    }
    async function manualPlan(evidence,proposedManualScore,proposedFinalGrade){
      const basis=await correctionBasis();
      return {...basis,...planManualCorrection({...basis,header,personId,evidence,proposedManualScore,proposedFinalGrade,computePeriodSnapshot})};
    }
    async function encodingPlan(proposedFinalGrade){
      const basis=await correctionBasis(),plan=planEncodingCorrection({...basis,header,personId,proposedFinalGrade});
      return plan?{...basis,...plan}:null;
    }
    if(input.action==="submit_grade_correction"){
      if(input.confirmReviewed!==true||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==(row?.revision||0))deny("failed-precondition","Review the current official grade and correction revision.");
      if(row&&(row.requesterPersonId!==member.personId||row.state!=="returned_for_correction"))deny("failed-precondition","An existing case must be resolved before creating another request.");
      const proposal=normalizeProposal(input);
      if(proposal.proposedFinalGrade===grade.finalGrade)deny("invalid-argument","No grade change is proposed.");
      const evidence=proposal.columnId?await currentEvidence({db,tx,prefix,ctx,offeringId,personId,header,columnId:proposal.columnId}):officialGradeEvidence({grade,officialRevision,sourceDigest:head.sourceDigest});
      if(evidence.kind!=="manual"&&input.proposedManualScore!==undefined&&input.proposedManualScore!==null)deny("invalid-argument","A manual score proposal requires manual evidence.");
      const revision=(row?.revision||0)+1,now=FieldValue.serverTimestamp(),state="submitted_for_review";
      let applicationProposal=evidence.kind==="manual"?(await manualPlan(evidence,input.proposedManualScore,proposal.proposedFinalGrade)).proposal:null;
      if(evidence.kind==="official_grade"&&proposal.reasonCategory==="calculation_encoding_error"){
        try{applicationProposal=(await encodingPlan(proposal.proposedFinalGrade))?.proposal||null;}
        catch(error){if(error.code!=="failed-precondition")throw error;}
      }
      const next={...eventBase,...proposal,evidence,applicationProposal,proposalRevision:revision,originalFinalGrade:grade.finalGrade,requesterPersonId:member.personId,requesterUid:ctx.uid,requiresShsCoordinator:policy.requiresShsCoordinator,revision,state,stageIndex:0,reviewers:[],lastDecisionReason:null,submittedAt:now,updatedAt:now};
      if(row)tx.update(ref,next);else tx.create(ref,{...next,createdAt:now});
      append(audit(row?"academic_grade_correction_resubmitted":"academic_grade_correction_requested",revision,state,{actorAuthority:"primary_teacher",reasonCategory:proposal.reasonCategory,originalFinalGrade:grade.finalGrade,proposedFinalGrade:proposal.proposedFinalGrade,evidenceRevision:evidence.sourceRevision,proposal,evidence,applicationProposal}));
      return {schoolId:ctx.schoolId,case:publicCase(next,stages)};
    }
    if(!caseDoc.exists)deny("not-found","Correction request is unavailable.");
    if(input.action==="withdraw_grade_correction"){
      if(row.requesterPersonId!==member.personId||!["submitted_for_review","returned_for_correction"].includes(row.state)||input.expectedRevision!==row.revision)deny("failed-precondition","The current request cannot be withdrawn.");
      const reason=typeof input.reason==="string"?input.reason.trim():"";
      if(reason.length<8||reason.length>500)deny("invalid-argument","Document the withdrawal reason.");
      const next={revision:row.revision+1,state:"withdrawn",lastDecisionReason:reason,updatedAt:FieldValue.serverTimestamp()};
      tx.update(ref,next);append(audit("academic_grade_correction_withdrawn",next.revision,next.state,{actorAuthority:"primary_teacher",reason,reasonCategory:row.reasonCategory}));
      return {schoolId:ctx.schoolId,case:publicCase({...row,...next},stages)};
    }
    const stage=correctionStage(row,member.personId,stages)||applicationStage(row,member.personId,stages);
    if(!stage)deny("permission-denied","Current independent review authority required.");
    let authority=null;
    if(["registrar","application"].includes(stage)){if(!member.roles?.includes("registrar"))deny("permission-denied","Registrar authority required.");}
    else {authority=await requireAcademicAuthority({db,tx,ctx,kind:stage,scopeId:stage==="sac"?offering.subjectId:stage==="shs_coordinator"?offering.programId:null});if(authority.personId!==member.personId)deny("permission-denied","Reviewer identity changed.");}
    let evidence=null;
    try{evidence=row.evidence?.kind==="official_grade"?officialGradeEvidence({grade,officialRevision,sourceDigest:head.sourceDigest}):await currentEvidence({db,tx,prefix,ctx,offeringId,personId,header,columnId:row.evidence?.columnId});}catch(error){if(error.code!=="failed-precondition")throw error;}
    let stale=!sameEvidence(row.evidence,evidence),plan=null;
    if(!stale&&row.applicationProposal?.kind==="manual"){
      try{plan=await manualPlan(evidence,row.applicationProposal.proposedManualScore,row.proposedFinalGrade);stale=plan.proposal.sourceDigest!==row.applicationProposal.sourceDigest||plan.proposal.sourceRevision!==row.applicationProposal.sourceRevision;}
      catch(error){if(!["failed-precondition","invalid-argument"].includes(error.code))throw error;stale=true;}
    }
    if(!stale&&row.applicationProposal?.kind==="encoding"){
      try{plan=await encodingPlan(row.proposedFinalGrade);stale=!plan||plan.proposal.sourceDigest!==row.applicationProposal.sourceDigest||plan.proposal.sourceRevision!==row.applicationProposal.sourceRevision||plan.proposal.verifiedFinalGrade!==row.applicationProposal.verifiedFinalGrade||row.evidence.kind!=="official_grade"||row.reasonCategory!=="calculation_encoding_error";}
      catch(error){if(error.code!=="failed-precondition")throw error;stale=true;}
    }
    const applying=stage==="application",enabled=applying&&applicationEnabled(policy,receipt)&&!stale&&!!plan&&!head.academicRecordReview&&Number.isSafeInteger(row.proposalRevision)&&row.proposalRevision>0&&row.revision===row.proposalRevision+stages.length;
    if(input.action==="review_grade_correction")return {schoolId:ctx.schoolId,studentName:String(grade.studentNameSnapshot||"Student"),case:publicCase(row,stages),currentStage:stage,stale,applicationEnabled:enabled,applicationSupported:!!plan};
    if(applying){
      if(input.action!=="apply_grade_correction"||!enabled||input.expectedRevision!==row.revision||input.expectedStage!==stage||input.expectedApplicationDigest!==plan?.proposal.sourceDigest||input.confirmReviewed!==true)
        deny("failed-precondition","Correction application is disabled, stale, unsupported or not confirmed.");
      const events=await Promise.all(Array.from({length:stages.length+1},(_,i)=>tx.get(ref.collection("events").doc(String(row.proposalRevision+i)))));
      if(!applicationHistoryMatches(row,events.map(d=>d.data()),stages))deny("data-loss","Exact approved correction history requires reconciliation.");
      const revision=officialRevision+1;
      if(!Number.isSafeInteger(revision)||revision>100)deny("resource-exhausted","Official revision capacity exceeded.");
      const newHeaderRef=finalRef.collection("revisions").doc(String(revision)),submissionId=hash(offeringId,revision),newReceiptRef=db.doc(prefix+"academic_grade_submissions/"+submissionId);
      const newGradeRefs=plan.gradeRefs.map(g=>g.collection("revisions").doc(String(revision)));
      const occupied=await Promise.all([tx.get(newHeaderRef),tx.get(newReceiptRef),...newGradeRefs.map(g=>tx.get(g))]);
      if(occupied.some(d=>d.exists))deny("failed-precondition","Replacement revision already exists.");
      let sourceRef=null;
      if(plan.proposal.kind==="manual"){
        sourceRef=db.doc(prefix+"class_record_scores/"+hash(offeringId,evidence.columnId,personId));const source=(await tx.get(sourceRef)).data();
        if(!source||source.schoolId!==ctx.schoolId||source.offeringId!==offeringId||source.personId!==personId||source.columnId!==evidence.columnId||source.score!==evidence.score||source.revision!==evidence.sourceRevision)deny("failed-precondition","Source score changed.");
      }else if(plan.proposal.kind!=="encoding")deny("failed-precondition","Unsupported correction application.");
      if(!sameCorrectionRoster(plan.grades,plan.snapshot.grades,personId)||
         plan.snapshot.grades.find(g=>g.personId===personId)?.finalGrade!==row.proposedFinalGrade||
         plan.grades.find(g=>g.personId===personId)?.finalGrade!==row.originalFinalGrade||
         row.originalFinalGrade===row.proposedFinalGrade||
         plan.snapshot.grades.some(g=>g.personId!==personId&&!plan.grades.some(old=>old.personId===g.personId&&gradeValueKey(old)===gradeValueKey(g))))
        deny("data-loss","Approved replacement would alter unrelated grades or the official roster.");
      const now=FieldValue.serverTimestamp(),sourceDigest=plan.snapshot.sourceDigest;
      const correction={caseId,personId,previousOfficialRevision:officialRevision,appliedRevision:revision,policyRevision:policy.revision};
      const officialRecording={schoolId:ctx.schoolId,offeringId,submissionId,finalizationRevision:revision,sourceDigest,...(header.computationEvidence?{computationEvidenceDigest:header.computationEvidence.digest}:{}),policyRevision:policy.revision,recordedByPersonId:member.personId,recordedByUid:ctx.uid,recordedAt:now,origin:"approved_grade_correction",correctionCaseId:caseId};
      const replacement={...header,revision,sourceDigest,finalizedByUid:ctx.uid,finalizedAt:now,updatedAt:now,correction};
      // The released pointer is intentionally unchanged. Old revisions remain immutable.
      tx.create(newHeaderRef,replacement);
      tx.update(finalRef,{...replacement,officialRecording,...(Object.prototype.hasOwnProperty.call(head,"submissionFreeze")?{submissionFreeze:FieldValue.delete()}:{}),academicRecordReview:{state:"pending_review",caseId,revision,personId,createdAt:now}});
      const byPerson=new Map(plan.snapshot.grades.map(g=>[g.personId,g]));
      for(let i=0;i<plan.gradeRefs.length;i++){
        const prior=plan.grades[i],g=byPerson.get(prior.personId);
        const values={...prior,finalizationRevision:revision,sourceDigest,initialGrade:g.initialGrade,periodGrade:g.periodGrade,finalGrade:g.finalGrade,categoryScores:g.categoryScores,cellStatuses:g.cellStatuses,
          finalizedByUid:ctx.uid,finalizedAt:now,updatedAt:now};
        tx.create(newGradeRefs[i],values);tx.set(plan.gradeRefs[i],values,{merge:false});
      }
      if(sourceRef)tx.update(sourceRef,{score:plan.proposal.proposedManualScore,previousScore:evidence.score,revision:plan.proposal.sourceRevision,updatedByUid:ctx.uid,updatedAt:now});
      tx.create(newReceiptRef,{schoolId:ctx.schoolId,offeringId,...Object.fromEntries(scopeKeys.map(k=>[k,offering[k]])),finalizationRevision:revision,sheetRevision:header.sheetRevision,sourceDigest,...(header.computationEvidence?{computationEvidenceDigest:header.computationEvidence.digest}:{}),studentCount:header.studentCount,
        state:"officially_recorded",revision:1,origin:"approved_grade_correction",correctionCaseId:caseId,previousSubmissionId:o.submissionId,teacherPersonId:row.requesterPersonId,submittedByUid:row.requesterUid,submittedAt:row.submittedAt,
        approval:{policyRevision:policy.revision,requiresShsCoordinator:policy.requiresShsCoordinator,officialRecordingEnabled:receipt.approval.officialRecordingEnabled===true,stageIndex:stages.length,reviewers:row.reviewers},officialRecording,updatedAt:now});
      const next={revision:row.revision+1,state:"applied",appliedRevision:revision,appliedSourceDigest:sourceDigest,appliedAt:now,appliedByPersonId:member.personId,updatedAt:now};
      tx.update(ref,next);
      append(audit("academic_grade_correction_applied",next.revision,next.state,{actorAuthority:"registrar",reasonCategory:row.reasonCategory,originalFinalGrade:row.originalFinalGrade,correctedFinalGrade:row.proposedFinalGrade,
        applicationKind:plan.proposal.kind,rawScoresChanged:Boolean(sourceRef),...(sourceRef?{originalScore:evidence.score,correctedScore:plan.proposal.proposedManualScore,previousSourceRevision:evidence.sourceRevision,sourceRevision:plan.proposal.sourceRevision}:{}),appliedRevision:revision,appliedSourceDigest:sourceDigest,
        previousReleasedRevision:Number(head.releasedRevision)||0,academicRecordReviewRequired:true}));
      return {schoolId:ctx.schoolId,case:publicCase({...row,...next},stages)};
    }
    if(input.action!=="decide_grade_correction"||input.expectedRevision!==row.revision||input.expectedStage!==stage||input.confirmReviewed!==true)deny("failed-precondition","Review the exact current correction before deciding.");
    if(stale&&input.decision==="approve")deny("failed-precondition","Supporting grade evidence changed. Return the correction for renewed evidence review.");
    if(stage==="registrar"&&input.decision==="approve"&&!plan)deny("failed-precondition","This correction has no supported verified application plan. Return it for reconciliation or reject it; no official grade may be overridden.");
    const reason=typeof input.reason==="string"?input.reason.trim():"",next=nextCorrectionDecision(row,member.personId,stages,input.decision,reason);
    tx.update(ref,{...next,lastDecisionReason:reason||null,updatedAt:FieldValue.serverTimestamp()});
    append(audit("academic_grade_correction_decided",next.revision,next.state,{stage,decision:input.decision,previousState:row.state,reason:reason||null,reasonCategory:row.reasonCategory,actorAuthority:stage,appointmentRevision:authority?.appointmentRevision||null,authorityRevision:authority?.authorityRevision||null,sourceStale:stale,applicationSourceDigest:row.applicationProposal?.sourceDigest||null}));
    return {schoolId:ctx.schoolId,case:publicCase({...row,...next,lastDecisionReason:reason||null},stages)};
  });
}
module.exports={correctionOperation,normalizeProposal,correctionStage,nextCorrectionDecision,caseScopeMatches,sameEvidence,officialGradeEvidence,planManualCorrection,planEncodingCorrection,sameCorrectionRoster,applicationStage,applicationEnabled,applicationHistoryMatches,appliedCorrectionMatches};
