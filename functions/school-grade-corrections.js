"use strict";
// One correction case per official student/offering revision. This is a request
// and approval workflow, not a grade writer. Application remains separate.
const {FieldValue,FieldPath}=require("firebase-admin/firestore");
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
  if(!categories.has(input.reasonCategory)||reason.length<8||reason.length>1000||evidenceNote.length<8||evidenceNote.length>1000||!id(input.columnId))
    deny("invalid-argument","Choose a reason category, explain the correction and identify supporting Class Record evidence.");
  if(!Number.isSafeInteger(input.proposedFinalGrade)||input.proposedFinalGrade<0||input.proposedFinalGrade>100)
    deny("invalid-argument","Enter a proposed integer final grade from 0 to 100.");
  return {reasonCategory:input.reasonCategory,reason,evidenceNote,columnId:input.columnId,proposedFinalGrade:input.proposedFinalGrade};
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
function publicCase(row,stages){
  return {caseId:row.caseId,offeringId:row.offeringId,personId:row.personId,officialRevision:row.officialRevision,revision:row.revision,state:row.state,
    originalFinalGrade:row.originalFinalGrade,proposedFinalGrade:row.proposedFinalGrade,reasonCategory:row.reasonCategory,reason:row.reason,evidenceNote:row.evidenceNote,
    evidence:row.evidence,stageIndex:row.stageIndex,stages,currentStage:row.state==="submitted_for_review"?stages[row.stageIndex]||null:null,lastDecisionReason:row.lastDecisionReason||null};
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
function sameEvidence(a,b){return !!a&&!!b&&["columnId","kind","taskId","sourceId","sourceRevision","score","maxPoints"].every(k=>a[k]===b[k]);}
async function correctionOperation({db,ctx,input,prefix,officialRecordingMatches,validApprovalPolicy,gradeApprovalStages}){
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
      let query=db.collection(prefix+"academic_grade_corrections").where(mode==="mine"?"requesterPersonId":"state", "==",mode==="mine"?member.personId:"submitted_for_review").orderBy(FieldPath.documentId()).limit(26);
      if(input.cursor)query=query.startAfter(input.cursor);
      const snap=await tx.get(query),page=snap.docs.slice(0,25),rows=[];
      for(const doc of page){
        const row=doc.data();
        if(row?.schoolId!==ctx.schoolId||!id(row.personId)||!scopeKeys.every(k=>id(row[k]))||typeof row.offeringId!=="string"||!Number.isSafeInteger(row.officialRevision)||row.caseId!==doc.id||doc.id!==hash(row.offeringId,row.personId,row.officialRevision)||typeof row.requiresShsCoordinator!=="boolean")continue;
        const stages=gradeApprovalStages(row.requiresShsCoordinator),stage=correctionStage(row,member.personId,stages);
        if(mode==="mine"?row.requesterPersonId!==member.personId:!stage||(stage==="registrar"?!registrar:!assignments.some(a=>a.kind===stage&&a.scopeId===(stage==="sac"?row.subjectId:stage==="shs_coordinator"?row.programId:null))))continue;
        const offering=(await tx.get(db.doc(prefix+"course_offerings/"+row.offeringId))).data();
        if(offering?.schoolId!==ctx.schoolId||!caseScopeMatches(row,ctx.schoolId,row.offeringId,row.personId,row.officialRevision,offering))continue;
        if(mode==="mine"){try{await verifyPrimary({db,tx,prefix,ctx,member,offering,offeringId:row.offeringId});}catch(e){if(e.code==="permission-denied")continue;throw e;}}
        const [subject,section,grade]=await Promise.all([
          tx.get(db.doc(prefix+"subjects/"+row.subjectId)),tx.get(db.doc(prefix+"sections/"+row.sectionId)),
          tx.get(db.doc(prefix+"class_record_period_grades/"+hash(row.offeringId,row.personId)+"/revisions/"+row.officialRevision))]);
        const g=grade.data();
        if(subject.data()?.schoolId!==ctx.schoolId||section.data()?.schoolId!==ctx.schoolId||g?.schoolId!==ctx.schoolId||g.offeringId!==row.offeringId||g.personId!==row.personId||g.finalizationRevision!==row.officialRevision||g.sourceDigest!==row.officialSourceDigest)continue;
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
    if(offering?.schoolId!==ctx.schoolId||!scopeKeys.every(k=>id(offering[k]))||!officialRecordingMatches(head,ctx.schoolId,offeringId)||head.revision!==officialRevision)
      deny("failed-precondition","Current official grade revision is unavailable.");
    const o=head.officialRecording;
    const [policyDoc,receiptDoc]=await Promise.all([tx.get(db.doc(prefix+"academic_grade_approval_policies/"+hash(offering.programId,offering.termId))),tx.get(db.doc(prefix+"academic_grade_submissions/"+o.submissionId))]);
    const policy=policyDoc.data(),receipt=receiptDoc.data();
    if(!validApprovalPolicy(policy,ctx.schoolId,offering.programId,offering.termId)||policy.revision!==o.policyRevision||receipt?.schoolId!==ctx.schoolId||receipt.offeringId!==offeringId||
      receipt.state!=="officially_recorded"||receipt.finalizationRevision!==officialRevision||receipt.sourceDigest!==head.sourceDigest||receipt.approval?.policyRevision!==policy.revision||
      receipt.approval?.requiresShsCoordinator!==policy.requiresShsCoordinator||receipt.officialRecording?.recordedByPersonId!==o.recordedByPersonId||
      ![head,header,grade].every(x=>x?.schoolId===ctx.schoolId&&x.offeringId===offeringId&&["yearId","termId","sectionId","subjectId"].every(k=>x[k]===offering[k])&&x.status==="finalized"&&x.sourceDigest===head.sourceDigest)||
      header.revision!==officialRevision||!Array.isArray(header.personIds)||!header.personIds.includes(personId)||grade.personId!==personId||grade.finalizationRevision!==officialRevision||
      !Number.isSafeInteger(grade.finalGrade)||grade.finalGrade<0||grade.finalGrade>100)
      deny("data-loss","Official grade evidence requires reconciliation.");
    const stages=gradeApprovalStages(policy.requiresShsCoordinator),teacherAction=["get_grade_correction","submit_grade_correction","withdraw_grade_correction"].includes(input.action);
    if(teacherAction)await verifyPrimary({db,tx,prefix,ctx,member,offering,offeringId});
    if(caseDoc.exists&&(!caseScopeMatches(row,ctx.schoolId,offeringId,personId,officialRevision,offering)||row.caseId!==caseId||row.officialSourceDigest!==head.sourceDigest||row.originalFinalGrade!==grade.finalGrade||row.policyRevision!==policy.revision||row.requiresShsCoordinator!==policy.requiresShsCoordinator))
      deny("data-loss","Correction case requires reconciliation.");
    if(input.action==="get_grade_correction"){
      if(row&&row.requesterPersonId!==member.personId)deny("permission-denied","The original requester owns this case; staff handoff requires review.");
      return {schoolId:ctx.schoolId,offeringId,personId,officialRevision,originalFinalGrade:grade.finalGrade,studentName:String(grade.studentNameSnapshot||"Student"),case:row?publicCase(row,stages):null,
        columns:(header.columns||[]).filter(c=>c.archived!==true&&(c.kind==="manual"||c.kind==="assessment"&&(!c.assessmentSource||c.assessmentSource==="school"))).map(c=>({columnId:c.columnId,label:String(c.label||"Evidence").slice(0,160)}))};
    }
    const eventBase={schoolId:ctx.schoolId,caseId,offeringId,personId,officialRevision,...Object.fromEntries(scopeKeys.map(k=>[k,offering[k]])),officialSourceDigest:head.sourceDigest,policyRevision:policy.revision};
    const audit=(action,revision,state,extra={})=>({...eventBase,action,revision,state,workflow:"academic_grade_correction",auditSchemaVersion:1,actorUid:ctx.uid,actorPersonId:member.personId,createdAt:FieldValue.serverTimestamp(),...extra});
    const append=(event)=>{tx.create(ref.collection("events").doc(String(event.revision)),event);tx.create(db.collection(prefix+"class_record_audit").doc(),event);};
    if(input.action==="submit_grade_correction"){
      if(input.confirmReviewed!==true||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==(row?.revision||0))deny("failed-precondition","Review the current official grade and correction revision.");
      if(row&&(row.requesterPersonId!==member.personId||row.state!=="returned_for_correction"))deny("failed-precondition","An existing case must be resolved before creating another request.");
      const proposal=normalizeProposal(input);
      if(proposal.proposedFinalGrade===grade.finalGrade)deny("invalid-argument","No grade change is proposed.");
      const evidence=await currentEvidence({db,tx,prefix,ctx,offeringId,personId,header,columnId:proposal.columnId});
      const revision=(row?.revision||0)+1,now=FieldValue.serverTimestamp(),state="submitted_for_review";
      const next={...eventBase,...proposal,evidence,originalFinalGrade:grade.finalGrade,requesterPersonId:member.personId,requesterUid:ctx.uid,requiresShsCoordinator:policy.requiresShsCoordinator,revision,state,stageIndex:0,reviewers:[],lastDecisionReason:null,submittedAt:now,updatedAt:now};
      if(row)tx.update(ref,next);else tx.create(ref,{...next,createdAt:now});
      append(audit(row?"academic_grade_correction_resubmitted":"academic_grade_correction_requested",revision,state,{actorAuthority:"primary_teacher",reasonCategory:proposal.reasonCategory,originalFinalGrade:grade.finalGrade,proposedFinalGrade:proposal.proposedFinalGrade,evidenceRevision:evidence.sourceRevision,proposal,evidence}));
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
    const stage=correctionStage(row,member.personId,stages);
    if(!stage)deny("permission-denied","Current independent review authority required.");
    let authority=null;
    if(stage==="registrar"){if(!member.roles?.includes("registrar"))deny("permission-denied","Registrar authority required.");}
    else {authority=await requireAcademicAuthority({db,tx,ctx,kind:stage,scopeId:stage==="sac"?offering.subjectId:stage==="shs_coordinator"?offering.programId:null});if(authority.personId!==member.personId)deny("permission-denied","Reviewer identity changed.");}
    let evidence=null;
    try{evidence=await currentEvidence({db,tx,prefix,ctx,offeringId,personId,header,columnId:row.evidence?.columnId});}catch(error){if(error.code!=="failed-precondition")throw error;}
    const stale=!sameEvidence(row.evidence,evidence);
    if(input.action==="review_grade_correction")return {schoolId:ctx.schoolId,studentName:String(grade.studentNameSnapshot||"Student"),case:publicCase(row,stages),currentStage:stage,stale};
    if(input.action!=="decide_grade_correction"||input.expectedRevision!==row.revision||input.expectedStage!==stage||input.confirmReviewed!==true)deny("failed-precondition","Review the exact current correction before deciding.");
    if(stale&&input.decision==="approve")deny("failed-precondition","Supporting score changed. Return the correction for renewed evidence review.");
    const reason=typeof input.reason==="string"?input.reason.trim():"",next=nextCorrectionDecision(row,member.personId,stages,input.decision,reason);
    tx.update(ref,{...next,lastDecisionReason:reason||null,updatedAt:FieldValue.serverTimestamp()});
    append(audit("academic_grade_correction_decided",next.revision,next.state,{stage,decision:input.decision,previousState:row.state,reason:reason||null,reasonCategory:row.reasonCategory,actorAuthority:stage,appointmentRevision:authority?.appointmentRevision||null,authorityRevision:authority?.authorityRevision||null,sourceStale:stale}));
    return {schoolId:ctx.schoolId,case:publicCase({...row,...next,lastDecisionReason:reason||null},stages)};
  });
}
module.exports={correctionOperation,normalizeProposal,correctionStage,nextCorrectionDecision,caseScopeMatches,sameEvidence};
