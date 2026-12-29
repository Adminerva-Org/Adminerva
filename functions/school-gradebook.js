"use strict";
/**
 * V4 Studio Gradebook: reviewer-private drafts and explicit publication of a
 * frozen submission version. V2 GitHub grading remains in legacy system
 * until a separate verified evidence adapter is migrated.
 */
const {FieldValue}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {assertOfferingGradeWritable}=require("./school-grade-write-fence.js");
const {rowKey,checkId}=require("./school-academics.js");
const {digestProject}=require("./school-studio-projects.js");
const {digestEvidence}=require("./school-github-evidence.js");
const {digestSubmission,multipleAnswerTransactionAllowed}=require("./school-assessment-submissions.js");
const {SOURCE:CHOICE_SOURCE,IDENTIFICATION_SOURCE,MATCHING_SOURCE,isObjectiveSource,objectiveQuestions,objectiveKey,checkedObjectiveScores,checkedMultipleAnswerScores,summarizeMultipleAnswerResponses,summarizeChoiceResponses,identificationResponseSummary,previewIdentificationAcceptance,choiceReleaseAllowed,assertChoiceRelease,assertChoiceGradeCapacity}=require("./multiple-choice-assessment.js");
const {writeSchoolNotification}=require("./school-notifications.js");
const {studentRecordUidAllowed}=require("./student-account-history.js");
const {planIdentificationGradeUpdates}=require("./identification-review.js");
const {summarizeMatchingResponses}=require("./matching-assessment.js");
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
function deny(code,message){throw new TenantAccessError(code,message)}
const DRAFT_SOURCES=new Set(["teacher","internal_ai","external_ai"]);
function githubHasSubmission(data){
 return Boolean(data?.submittedAt)&&
   Array.isArray(data?.selectedCommitShas)&&
   data.selectedCommitShas.length>0&&
   ["submitted","approved","reviewed"].includes(data?.status);
}
function validateScores(criteria,rubric){
 if(!Array.isArray(rubric)||!rubric.length||!Array.isArray(criteria)||
    criteria.length!==rubric.length)
  deny("invalid-argument","Every published rubric criterion needs a score breakdown.");
 let awarded=0,pending=0;
 const cleaned=criteria.map((item,index)=>{
  const maximum=Number(rubric[index].points);
  const value=item?.awardedPoints,awaiting=item?.pendingPoints;
  if(!Number.isFinite(maximum)||maximum<=0||
     typeof value!=="number"||!Number.isFinite(value)||value<0||
     typeof awaiting!=="number"||!Number.isFinite(awaiting)||awaiting<0||
     value+awaiting>maximum+0.000001)
   deny("invalid-argument","Criterion "+(index+1)+" exceeds its available points or has invalid pending points.");
  const comment=String(item.comment||"").trim();
  if(comment.length>1000)deny("invalid-argument","Criterion feedback is too long.");
  awarded+=value;pending+=awaiting;
  return {name:String(rubric[index].name),maximum,awardedPoints:value,pendingPoints:awaiting,comment};
 });
 return {criteria:cleaned,awarded,total:rubric.reduce((s,r)=>s+Number(r.points),0),pending};
}
function validatedBulkLinkReview(source,input){
 // A frozen HTTPS link proves that a URL was submitted, not what it shows.
 // Bulk AI scoring requires the teacher's per-student review of the actual link.
 const note=String(input?.artifactReviewNote||"").trim();
 if(source==="link"&&(input?.onlyIfUngraded===true||input?.expectedDraftRevision!==undefined)&&
    (input.externalArtifactVerified!==true||note.length<15||note.length>3000))
  deny("failed-precondition","Bulk grading of an external submission link requires individual teacher artifact verification and a 15–3000 character review note.");
 return note;
}
// Reuse the internal school capability; production supplies no capability.
function multipleAnswerGradebookAllowed(task,schoolId,enabled){
 return task?.status==="deployed"&&task.published===true&&multipleAnswerTransactionAllowed(task,schoolId,enabled);
}
function assertMultipleAnswerGradeReady(grade,task,submission){
 const scores=validateScores(grade.criteria,task.rubric);
 assertChoiceGradeCapacity(scores.criteria);
 if(grade.gradeSchema!=="rubric_v1"||grade.evidenceType!=="multiple_answer"||
    submission.submissionSource!=="multiple_answer"||grade.personId!==submission.personId||
    grade.studentUid!==submission.studentUid||grade.submissionVersion!==submission.currentVersion||
    grade.submissionDigest!==submission.submissionDigest||
    digestSubmission("multiple_answer",submission.payload)!==submission.submissionDigest||
    scores.pending!==0||grade.pending!==0||scores.total!==grade.total||scores.awarded!==grade.awarded)
  deny("failed-precondition","Multiple-answer grade no longer matches its frozen evidence and rubric.");
}
function createSchoolGradebookService({db,multipleAnswerTransactionEnabled=null}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({db,request,schoolId:input.schoolId});
  const prefix="schools/"+ctx.schoolId+"/";
  const schoolRef=db.doc("platform_schools/"+ctx.schoolId);
  const memberRef=db.doc(prefix+"memberships/"+ctx.uid);
  const grades=db.collection(prefix+"student_grades");
  if(input.action==="my_published"){
   if(!ctx.roles.includes("student"))deny("permission-denied","Student grade access is required.");
   const member=await memberRef.get(),personId=member.data()?.personId;
   if(!personId||member.data().status!=="active")
    deny("failed-precondition","Link your school identity before loading academic results.");
   const person=await db.doc(prefix+"people/"+checkId(personId,"Person ID",128)).get();
   if(!person.exists||person.data().schoolId!==ctx.schoolId||
      person.data().authUid!==ctx.uid||person.data().kind!=="student")
    deny("permission-denied","Your school identity is not verified.");
   const snap=await grades.where("personId","==",personId).limit(101).get();
   if(snap.size===101)deny("resource-exhausted","Published grade history requires pagination.");
   return {grades:snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
      doc.data().status==="published"&&doc.data().personId===personId&&
      studentRecordUidAllowed(person.data(),ctx.uid,doc.data().studentUid))
     .map(doc=>({gradeId:doc.id,taskId:doc.data().taskId,
      total:doc.data().total,awarded:doc.data().awarded,
      criteria:Array.isArray(doc.data().criteria)?doc.data().criteria:[],feedback:doc.data().feedback,
      gradeSchema:doc.data().gradeSchema||"rubric_v1",
      evidenceType:doc.data().evidenceType||"studio",revision:doc.data().revision,
      publishedAt:doc.data().publishedAt?.toMillis?.()||null,
      lastCorrectedAt:doc.data().lastCorrectedAt?.toMillis?.()||null}))};
  }
  if(!ctx.roles.includes("teacher"))deny("permission-denied","Gradebook teacher access is required.");
  const taskId=checkId(input.taskId,"Task ID",128);
  const taskRef=db.doc(prefix+"assessments/"+taskId);
  const task=await taskRef.get();
  if(!task.exists||task.data().schoolId!==ctx.schoolId||
     (!ctx.platformOverride&&(task.data().reviewerUid||task.data().ownerUid)!==ctx.uid)||
     !(["studio","github","text","link",CHOICE_SOURCE,IDENTIFICATION_SOURCE,MATCHING_SOURCE].includes(task.data().submissionSource)||multipleAnswerGradebookAllowed(task.data(),ctx.schoolId,multipleAnswerTransactionEnabled)))
   deny("permission-denied","You are not the currently responsible teacher for this school assessment.");
  const source=task.data().submissionSource,offeringId=task.data().offeringId;
  const multiple=source==="multiple_answer",objective=isObjectiveSource(source)||multiple;
  if(multiple&&["convert_legacy_scalar","convert_legacy_published"].includes(input.action))deny("invalid-argument","Multiple-answer grades do not use historical scalar conversion.");
  if(["choice_summary","matching_summary","multiple_answer_summary","identification_review","identification_preview","identification_accept"].includes(input.action)){
   if(input.action==="choice_summary"?source!==CHOICE_SOURCE:input.action==="matching_summary"?source!==MATCHING_SOURCE:input.action==="multiple_answer_summary"?!multiple:source!==IDENTIFICATION_SOURCE)
    deny("invalid-argument","Choose the corresponding objective assessment format.");
   const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
   const approvalAction=["identification_preview","identification_accept"].includes(input.action);
   const responseLimit=approvalAction?100:200;
   // Consistent review/approval snapshot. Same teacher authority as Gradebook.
   return db.runTransaction(async tx=>{
    const [school,member,grant,current,keyDoc,submissions]=await Promise.all([
     tx.get(schoolRef),tx.get(memberRef),tx.get(grantRef),tx.get(taskRef),
     tx.get(db.doc(prefix+"assessment_private/"+taskId)),
     tx.get(db.collection(prefix+"assessment_submissions").where("taskId","==",taskId).limit(responseLimit+1))
    ]);
    const task=current.data(),key=keyDoc.data();
    if(!school.exists||!["active","pilot"].includes(school.data().state)||!task||
       task.schoolId!==ctx.schoolId||task.offeringId!==offeringId||task.submissionSource!==source||
       (!ctx.platformOverride&&(!member.exists||member.data().schoolId!==ctx.schoolId||
        member.data().status!=="active"||!member.data().roles?.includes("teacher")||
        !grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
        grant.data().offeringId!==offeringId||grant.data().status!=="active"||
        (task.reviewerUid||task.ownerUid)!==ctx.uid)))
     deny("permission-denied","Your assigned assessment access changed.");
    if(multiple&&(ctx.platformOverride||!multipleAnswerGradebookAllowed(task,ctx.schoolId,multipleAnswerTransactionEnabled)))
     deny("permission-denied","Multiple-answer analysis requires the current assigned teacher and enabled school capability.");
    if(!key||key.schoolId!==ctx.schoolId||key.taskId!==taskId||
       key.blueprintId!==task.blueprintId||key.blueprintRevision!==task.blueprintRevision)
     deny("failed-precondition","The frozen teacher answer key is unavailable.");
    // A lost acknowledgement must not repeat a grade-changing operation.
    // Receipt is private, task/actor/selection-bound, and read only after the
    // same current authorization and frozen-key checks as a new approval.
    let approvalReceipt=null;
    if(input.action==="identification_accept"){
     if(typeof input.previewToken!=="string"||! /^[a-f0-9]{64}$/.test(input.previewToken)||
        !Array.isArray(input.selections)||!input.selections.length||input.selections.length>100)
      deny("invalid-argument","Preview the selected answers before approval.");
     approvalReceipt=keyDoc.ref.collection("identification_approval_receipts").doc(input.previewToken);
     const receipt=await tx.get(approvalReceipt);
     if(receipt.exists){
      const prior=receipt.data();
      if(prior.schoolId!==ctx.schoolId||prior.taskId!==taskId||prior.offeringId!==offeringId||
         prior.actorUid!==ctx.uid||prior.selectionDigest!==hash(input.selections))
       deny("permission-denied","This approval receipt does not belong to the selected operation.");
      return {...prior.result,alreadyAccepted:true};
     }
    }
    if(submissions.size>responseLimit)deny("resource-exhausted",approvalAction?"Atomic alternative approval is limited to 100 response records. No key or grades changed.":"Response analysis requires pagination for more than 200 response records.");
    // Do not silently count invalid or ambiguous recovered records.
    const rows=submissions.docs.filter(doc=>["submitted","reviewed"].includes(doc.data().status));
    const persons=new Set();
    const answers=[],bindings=[];
    for(const doc of rows){
     const head=doc.data();
     if(head.schoolId!==ctx.schoolId||head.taskId!==taskId||head.offeringId!==offeringId||
        head.submissionSource!==source||!head.personId||persons.has(head.personId)||
        !Number.isSafeInteger(head.currentVersion)||head.currentVersion<1)
      deny("failed-precondition","A response requires identity or version reconciliation before analysis.");
     persons.add(head.personId);
     const [snapshot,person]=await Promise.all([tx.get(doc.ref.collection("versions").doc(String(head.currentVersion))),
      tx.get(db.doc(prefix+"people/"+checkId(head.personId,"Person ID",128)))]);
     const row=snapshot.data(),identity=person.data();
     if(!identity||identity.schoolId!==ctx.schoolId||identity.kind!=="student"||
        !studentRecordUidAllowed(identity,identity.authUid,head.studentUid)||
        !row||row.schoolId!==ctx.schoolId||row.taskId!==taskId||row.offeringId!==offeringId||
        row.studentUid!==head.studentUid||row.personId!==head.personId||row.version!==head.currentVersion||
        row.submissionSource!==source||row.submissionDigest!==head.submissionDigest||
        row.submissionDigest!==digestSubmission(source,row.payload))
      deny("failed-precondition","An immutable response could not be verified.");
     if(multiple&&digestSubmission(source,head.payload)!==head.submissionDigest)
      deny("failed-precondition","Multiple-answer response head differs from frozen evidence.");
     answers.push(row.payload.answers);
     bindings.push({submissionId:doc.id,head,identity});
    }
    if(source===IDENTIFICATION_SOURCE){
     const questions=objectiveQuestions(task),accepted=objectiveKey(source,key);
     const summary=identificationResponseSummary(questions,accepted,task.rubric,answers,{readOnly:!approvalAction});
     if(["identification_preview","identification_accept"].includes(input.action)){
      const preview=previewIdentificationAcceptance(questions,accepted,task.rubric,answers,input.selections);
      const gradeRows=await tx.get(grades.where("taskId","==",taskId).limit(101));
      if(gradeRows.size===101)deny("resource-exhausted","Identification approval requires grade pagination.");
      const revision=key.identificationKeyRevision??1;
      if(!Number.isSafeInteger(revision)||revision<1||revision>=1000)deny("failed-precondition","Identification key revision is invalid or its limit was reached.");
      const context={schoolId:ctx.schoolId,taskId,offeringId};
      const records=gradeRows.docs.map(doc=>({id:doc.id,data:doc.data()}));
      if(records.some(row=>row.id!==hash(taskId,row.data.studentUid)))deny("failed-precondition","A grade has a noncanonical record ID. Reconcile it before approval.");
      const plan=planIdentificationGradeUpdates({context,questions,key:accepted,rubric:task.rubric,answers,bindings,records,preview});
      // Read the same authoritative Class Record lock inside the preview/approval
      // transaction. Existing approval receipts return before this read.
      let governanceBlocked=false;
      try{await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});}catch(error){
       if(input.action!=="identification_preview"||error.code!=="failed-precondition")throw error;
       governanceBlocked=true;
      }
      const ready=!governanceBlocked&&task.published===true&&["active","closed"].includes(task.lifecycle||"active")&&
       !task.choiceResultsReleasedAt&&!records.some(row=>row.data.status==="published")&&
       choiceReleaseAllowed(task);
      // Bind the preview to the exact task/window, key, choices, immutable
      // evidence and current grade records. A transaction retry recomputes it.
      const token=hash("identification_accept_v1",ctx.schoolId,ctx.uid,taskId,task.revision,
       task.lifecycle,task.dueAt?.toMillis?.(),task.allowLateSubmissions,revision,accepted,
       input.selections,bindings.map(({submissionId,head,identity})=>[submissionId,head.currentVersion,head.submissionDigest,head.status,head.personId,identity.authUid,identity.previousAuthUids||[]]),
       records.map(row=>[row.id,row.data]));
      const result={taskId,affectedResponses:preview.affectedResponses,pointsAdded:preview.pointsAdded,
       responses:answers.length,excluded:submissions.size-rows.length,keyRevision:revision,
       eligibleDrafts:plan.updates.length,eligiblePointsAdded:plan.pointsAdded,manualPreserved:plan.manualPreserved,
       missingGrades:plan.missingGrades,approvalAllowed:ready,governanceBlocked,previewToken:token};
      if(input.action==="identification_preview")return {...result,previewOnly:true};
      if(!ready)deny("failed-precondition","Close the assessment or wait for its deadline before accepting alternatives. Released results require formal grade correction.");
      if(typeof input.previewToken!=="string"||input.previewToken!==token)
       deny("failed-precondition","The key, submissions or grades changed. Preview the selected answers again.");
      const nextRevision=revision+1,now=FieldValue.serverTimestamp();
      const history=keyDoc.ref.collection("identification_key_revisions");
      const [priorHistory,nextHistory]=await Promise.all([tx.get(history.doc(String(revision))),tx.get(history.doc(String(nextRevision)))]);
      const priorKey=priorHistory.data();
      if(nextHistory.exists||(!priorHistory.exists&&revision!==1)||
         (priorHistory.exists&&(!priorKey||priorKey.schoolId!==context.schoolId||priorKey.taskId!==taskId||
          priorKey.offeringId!==offeringId||priorKey.revision!==revision||
          priorKey.action!==(revision===1?"original_key_preserved":"identification_alternatives_accepted")||
          hash(priorKey.identificationKey)!==hash(accepted))))
       deny("failed-precondition","Identification key history requires reconciliation.");
      // Bound the complete atomic write, including grade revisions and old
      // and new key history. Never partly apply a large approval.
      const keyBytes=Buffer.byteLength(JSON.stringify([accepted,preview.key,preview.key]),"utf8");
      if(keyBytes+plan.writeBytes>4*1024*1024)
       deny("resource-exhausted","This approval is too large for an atomic update. Select fewer answer groups.");
      if(!priorHistory.exists)tx.create(history.doc(String(revision)),{
       ...context,revision,identificationKey:accepted,action:"original_key_preserved",createdAt:now});
      tx.create(history.doc(String(nextRevision)),{...context,revision:nextRevision,identificationKey:preview.key,
       selections:input.selections,actorUid:ctx.uid,action:"identification_alternatives_accepted",createdAt:now});
      tx.update(keyDoc.ref,{identificationKey:preview.key,identificationKeyRevision:nextRevision,updatedAt:now});
      for(const update of plan.updates){
       const ref=grades.doc(update.id),next={...update.previous,...update.scores,
        revision:update.previous.revision+1,identificationKeyRevision:nextRevision,
        updatedAt:now,reviewSuggested:update.scores.awarded===0};
       tx.update(ref,{...update.scores,revision:next.revision,identificationKeyRevision:nextRevision,updatedAt:now,reviewSuggested:next.reviewSuggested});
       tx.create(ref.collection("revisions").doc(String(next.revision)),{...next,action:"identification_grade_recalculated",actorUid:ctx.uid,createdAt:now});
       tx.create(db.collection(prefix+"grade_audit").doc(),{...context,studentUid:next.studentUid,actorUid:ctx.uid,action:"identification_grade_recalculated",revision:next.revision,keyRevision:nextRevision,createdAt:now});
      }
      tx.create(db.collection(prefix+"grade_audit").doc(),{...context,actorUid:ctx.uid,action:"identification_alternatives_accepted",
       previousKeyRevision:revision,keyRevision:nextRevision,groupCount:input.selections.length,
       affectedResponses:preview.affectedResponses,recalculatedDrafts:plan.updates.length,
       manualPreserved:plan.manualPreserved,missingGrades:plan.missingGrades,pointsAdded:plan.pointsAdded,createdAt:now});
      const approved={taskId,keyRevision:nextRevision,affectedResponses:preview.affectedResponses,
       recalculatedDrafts:plan.updates.length,pointsAdded:plan.pointsAdded,manualPreserved:plan.manualPreserved,missingGrades:plan.missingGrades};
      tx.create(approvalReceipt,{...context,actorUid:ctx.uid,selectionDigest:hash(input.selections),result:approved,createdAt:now});
      return {...approved,alreadyAccepted:false};
     }
     if(Buffer.byteLength(JSON.stringify(summary),"utf8")>512*1024)
      deny("resource-exhausted","Identification review exceeds the current response budget; question-scoped pagination is required.");
     return {taskId,...summary,approvalCapacityAvailable:submissions.size<=100,excluded:submissions.size-rows.length};
    }
    if(multiple){
     const summary=summarizeMultipleAnswerResponses(task.multipleAnswerQuestions,key.multipleAnswerKey,task.rubric,answers);
     if(Buffer.byteLength(JSON.stringify(summary),"utf8")>512*1024)deny("resource-exhausted","Multiple-answer analysis exceeds its response budget.");
     return {taskId,...summary,excluded:submissions.size-rows.length};
    }
    if(source===MATCHING_SOURCE)return {taskId,...summarizeMatchingResponses(objectiveQuestions(task),objectiveKey(source,key),task.rubric,answers),excluded:submissions.size-rows.length};
    return {taskId,...summarizeChoiceResponses(task.multipleChoiceQuestions,key.multipleChoiceKey,task.rubric,answers),
     excluded:submissions.size-rows.length};
   });
  }
  if(input.action==="list_task_results"){
    const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
    if(!ctx.platformOverride){
      const [member,grant]=await Promise.all([memberRef.get(),grantRef.get()]);
      if(!member.exists||member.data().status!=="active"||member.data().schoolId!==ctx.schoolId||
         !Array.isArray(member.data().roles)||!member.data().roles.includes("teacher")||
         !grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
         grant.data().offeringId!==offeringId||grant.data().status!=="active")
        deny("permission-denied","This assessment's result access is no longer assigned to you.");
    }
    const resultLimit=objective?200:100;
    const snap=await grades.where("taskId","==",taskId).limit(resultLimit+1).get();
    if(snap.size>resultLimit)deny("resource-exhausted","Assessment results require pagination.");
    const rows=snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().offeringId===offeringId&&(!multiple||doc.data().evidenceType===source));
    const people=await Promise.all(rows.map(doc=>db.doc(prefix+"people/"+doc.data().personId).get()));
    return {taskId,bulkPublicationRevisionVersion:1,results:rows.map((doc,index)=>{
      const data=doc.data(),person=people[index];
      return {
        gradeId:doc.id,studentUid:data.studentUid,personId:data.personId,
        studentName:person.exists&&person.data().schoolId===ctx.schoolId?person.data().displayName:"Student",
        status:data.status,awarded:data.awarded,total:data.total,pending:data.pending||0,
        reviewSuggested:data.status==="draft"&&(data.reviewSuggested===true||source==="github"||data.awarded===0),
        evidenceType:data.evidenceType||source,submissionVersion:data.submissionVersion,
        revision:data.revision||1,publishedAt:data.publishedAt?.toMillis?.()||null,
        updatedAt:data.updatedAt?.toMillis?.()||null
      };
    })};
  }
  if(input.action==="publish_task_drafts"){
   const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
   if(!ctx.platformOverride){
    const [member,grant]=await Promise.all([memberRef.get(),grantRef.get()]);
    if(!member.exists||member.data().status!=="active"||member.data().schoolId!==ctx.schoolId||
       !Array.isArray(member.data().roles)||!member.data().roles.includes("teacher")||
       !grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
       grant.data().offeringId!==offeringId||grant.data().status!=="active")
      deny("permission-denied","This assessment's grading rights are no longer assigned to you.");
   }
   assertChoiceRelease(task.data());
   const snap=await grades.where("taskId","==",taskId).limit(201).get();
   if(snap.size===201)deny("resource-exhausted","Bulk publication requires pagination for this assessment.");
   const rows=snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
     doc.data().offeringId===offeringId&&doc.data().status==="draft");
   const zeroSkipped=0;
   // New objective clients bind confirmation to the displayed grade revisions.
   // Older callers retain compatibility, but every transaction pins its query snapshot.
   let expected=null;
   if(multiple&&input.expectedGradeRevisions===undefined)deny("invalid-argument","Select the exact reviewed grade revisions before publication.");
   if(input.expectedGradeRevisions!==undefined){
    if(!Array.isArray(input.expectedGradeRevisions)||input.expectedGradeRevisions.length<1||input.expectedGradeRevisions.length>200)
     deny("invalid-argument","Select 1–200 reviewed grade revisions for publication.");
    expected=new Map();
    for(const item of input.expectedGradeRevisions){
     const id=checkId(item?.gradeId,"Grade ID",128);
     if(!Number.isInteger(item?.revision)||item.revision<1||expected.has(id))
      deny("invalid-argument","Each grade requires one valid expected revision.");
     expected.set(id,item.revision);
    }
   }
   const candidates=expected?rows.filter(doc=>expected.get(doc.id)===(doc.data().revision||1)):rows;
   const selectedIds=new Set(candidates.map(doc=>doc.id));
   const alreadyPublished=expected?snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&
    doc.data().offeringId===offeringId&&doc.data().status==="published"&&
    expected.has(doc.id)&&doc.data().revision===expected.get(doc.id)+1).length:0;
   const staleIds=expected?[...expected.keys()].filter(id=>!selectedIds.has(id)&&!snap.docs.some(doc=>
    doc.id===id&&doc.data().schoolId===ctx.schoolId&&doc.data().offeringId===offeringId&&
    doc.data().status==="published"&&doc.data().revision===expected.get(id)+1)):[];
   const collectionName=source==="studio"?"studio_submissions":
     source==="github"?"github_evidence":"assessment_submissions";
   const digestOf=data=>source==="studio"?data.contentDigest:
     source==="github"?data.evidenceDigest:data.submissionDigest;
   const frozenValid=snapshot=>{
    if(!snapshot.exists)return false;
    const data=snapshot.data();
    if(source==="studio")
      return data.contentDigest&&data.contentDigest===digestProject(data.files,data.artifacts||{});
    if(source==="github")
      return data.evidenceDigest&&data.evidenceDigest===
        digestEvidence(data.repository,data.selectedCommitShas||[],data.checkpointSha);
    return data.submissionDigest&&data.submissionDigest===digestSubmission(source,data.payload);
   };
   const taskTotal=Array.isArray(task.data().rubric)?
     task.data().rubric.reduce((sum,row)=>sum+Number(row.points||0),0):0;
   let published=0,failed=staleIds.length;
   const failedGradeIds=staleIds.slice(0,25);
   for(const record of candidates){
    try{
     let studentUidForNotification=null;
     await db.runTransaction(async tx=>{
      // Recheck current teacher authority and submission-window state inside
      // the objective publication transaction, not only before the loop.
      let objectiveTask=null;
      if(objective){
       const [school,member,grant,latest]=await Promise.all([tx.get(schoolRef),tx.get(memberRef),tx.get(grantRef),tx.get(taskRef)]);
       if(!school.exists||!["active","pilot"].includes(school.data().state)||
          !latest.exists||latest.data().schoolId!==ctx.schoolId||latest.data().offeringId!==offeringId||
          latest.data().submissionSource!==source||
          (!ctx.platformOverride&&(!member.exists||member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||
           !Array.isArray(member.data().roles)||!member.data().roles.includes("teacher")||
           !grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
           grant.data().offeringId!==offeringId||grant.data().status!=="active"||
           (latest.data().reviewerUid||latest.data().ownerUid)!==ctx.uid)))
        deny("permission-denied","Objective grade publication authority changed.");
       objectiveTask=latest.data();
       if(multiple&&!multipleAnswerGradebookAllowed(objectiveTask,ctx.schoolId,multipleAnswerTransactionEnabled))deny("failed-precondition","Multiple-answer grading capability changed.");
       assertChoiceRelease(objectiveTask);
      }
      await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
      const current=await tx.get(record.ref);
      if(!current.exists||current.data().status!=="draft")
       deny("failed-precondition","Draft changed before publication.");
      const grade=current.data();
      if((grade.revision||1)!==(record.data().revision||1)||
         (expected&&expected.get(record.id)!==(grade.revision||1)))
       deny("failed-precondition","The selected grade revision changed before publication.");
      if(grade.schoolId!==ctx.schoolId||grade.taskId!==taskId||grade.offeringId!==offeringId||
         typeof grade.awarded!=="number"||!Number.isFinite(grade.awarded)||grade.awarded<0||grade.awarded>taskTotal||
         Number(grade.pending||0)!==0||Number(grade.total)!==taskTotal)
       deny("failed-precondition","Draft score is incomplete or no longer matches the published rubric.");
      const submissionRef=db.doc(prefix+collectionName+"/"+checkId(grade.submissionId,"Submission ID",128));
      const submission=await tx.get(submissionRef);
      if(!submission.exists||submission.data().schoolId!==ctx.schoolId||
         submission.data().taskId!==taskId||submission.data().studentUid!==grade.studentUid||
         submission.data().offeringId!==offeringId||
         !((source==="github"&&githubHasSubmission(submission.data()))||
           (source!=="github"&&["submitted","reviewed"].includes(submission.data().status)))||
         submission.data().currentVersion!==grade.submissionVersion||
         digestOf(submission.data())!==grade.submissionDigest)
       deny("failed-precondition","Draft no longer matches the current frozen student evidence.");
      const version=await tx.get(submissionRef.collection("versions").doc(String(grade.submissionVersion))),
        studentPerson=await tx.get(db.doc(prefix+"people/"+checkId(grade.personId,"Student person",128)));
      if(!version.exists||version.data().schoolId!==ctx.schoolId||
         version.data().taskId!==taskId||version.data().offeringId!==offeringId||
         version.data().studentUid!==grade.studentUid||version.data().personId!==grade.personId||
         version.data().version!==grade.submissionVersion||
         digestOf(version.data())!==grade.submissionDigest||!frozenValid(version))
       deny("failed-precondition","Frozen evidence validation failed.");
      if(multiple){
       if(version.data().submissionSource!==source)deny("failed-precondition","Frozen multiple-answer format changed.");
       assertMultipleAnswerGradeReady(grade,objectiveTask,submission.data());
      }
      if(!studentPerson.exists||studentPerson.data().schoolId!==ctx.schoolId||
         studentPerson.data().kind!=="student"||studentPerson.data().status!=="active"||
         typeof studentPerson.data().authUid!=="string")
       deny("failed-precondition","The student's current verified account is unavailable for grade publication.");
      studentUidForNotification=studentPerson.data().authUid;
      const now=FieldValue.serverTimestamp(),revision=(grade.revision||0)+1;
      if(objectiveTask&&!objectiveTask.choiceResultsReleasedAt)
       tx.update(taskRef,{choiceResultsReleasedAt:now,choiceResultsReleasedByUid:ctx.uid});
      tx.update(record.ref,{status:"published",publishedAt:now,publishedByUid:ctx.uid,
        revision,updatedAt:now});
      tx.update(submissionRef,{status:"reviewed",reviewedByUid:ctx.uid,
        reviewedVersion:grade.submissionVersion,updatedAt:now});
      tx.create(record.ref.collection("revisions").doc(String(revision)),{
        ...grade,status:"published",revision,publishedAt:now,publishedByUid:ctx.uid,
        action:"grade_bulk_published",createdAt:now
      });
      tx.create(db.collection(prefix+"grade_audit").doc(),{
        schoolId:ctx.schoolId,taskId,studentUid:grade.studentUid,actorUid:ctx.uid,
        action:"grade_bulk_published",revision,createdAt:now
      });
     });
     published++;
     if(studentUidForNotification)await writeSchoolNotification({
       db,schoolId:ctx.schoolId,uid:studentUidForNotification,
       id:"grade_published_"+taskId+"_"+record.id,
       title:"Grade published",
       body:(task.data().title||"Assessment")+" · your reviewed result is now available.",
       type:"grade",sourceId:taskId,target:"student-assessments.html"
     }).catch(()=>{});
    }catch(error){
     failed++;
     if(failedGradeIds.length<25)failedGradeIds.push(record.id);
    }
   }
   return {taskId,published,alreadyPublished,zeroSkipped,failed,failedGradeIds,
     remainingDrafts:Math.max(0,rows.length-published)};
  }

  const studentUid=checkId(input.studentUid,"Student UID",128);
  const gradeRef=grades.doc(hash(taskId,studentUid));
  const submissionCollection=source==="studio"?"studio_submissions":
    source==="github"?"github_evidence":"assessment_submissions";
  const submissionRef=db.doc(prefix+submissionCollection+"/"+
    hash(ctx.schoolId,taskId,studentUid));
  const evidenceDigest=data=>source==="studio"?data.contentDigest:
    source==="github"?data.evidenceDigest:data.submissionDigest;
  const gradeable=data=>source==="github"?
    githubHasSubmission(data):["submitted","reviewed"].includes(data.status);
  const verifyFrozen=snapshot=>{
    if(!snapshot.exists)return false;
    const data=snapshot.data();
    if(source==="studio")
      return data.contentDigest&&data.contentDigest===digestProject(data.files,data.artifacts||{});
    if(source==="github")
      return data.evidenceDigest&&data.evidenceDigest===
        digestEvidence(data.repository,data.selectedCommitShas||[],data.checkpointSha);
    return data.submissionDigest&&data.submissionDigest===digestSubmission(source,data.payload);
  };
  const verifyFrozenBinding=(snapshot,submission,version)=>{
    if(!snapshot.exists)return false;
    const data=snapshot.data();
    return data.schoolId===ctx.schoolId&&data.taskId===taskId&&
      data.offeringId===offeringId&&data.studentUid===studentUid&&
      data.personId===submission.personId&&data.version===version&&
      (!multiple||(data.submissionSource===source&&submission.submissionSource===source&&digestSubmission(source,submission.payload)===evidenceDigest(submission)))&&
      evidenceDigest(data)===evidenceDigest(submission)&&verifyFrozen(snapshot);
  };
  const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
  async function authorize(tx){
   const [school,member,grant,currentTask,submission]=await Promise.all([
    tx.get(schoolRef),tx.get(memberRef),tx.get(grantRef),tx.get(taskRef),tx.get(submissionRef)
   ]);
   const schoolInvalid=!school.exists||!["active","pilot"].includes(school.data().state);
   const teacherAuthorityInvalid=!ctx.platformOverride&&(
      !member.exists||member.data().status!=="active"||member.data().schoolId!==ctx.schoolId||
      !Array.isArray(member.data().roles)||!member.data().roles.includes("teacher")||
      !grant.exists||grant.data().status!=="active"||
      grant.data().teacherUid!==ctx.uid||grant.data().schoolId!==ctx.schoolId||
      grant.data().offeringId!==offeringId||
      (currentTask.exists&&(currentTask.data().reviewerUid||currentTask.data().ownerUid)!==ctx.uid)
   );
   const bindingInvalid=!currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||currentTask.data().offeringId!==offeringId||currentTask.data().submissionSource!==source||
      !submission.exists||submission.data().schoolId!==ctx.schoolId||
      submission.data().taskId!==taskId||submission.data().studentUid!==studentUid||
      submission.data().offeringId!==offeringId;
   if(schoolInvalid||teacherAuthorityInvalid||bindingInvalid||(multiple&&(!multipleAnswerGradebookAllowed(currentTask.data(),ctx.schoolId,multipleAnswerTransactionEnabled)||submission.data().submissionSource!==source)))
    deny("permission-denied","Review permission, assessment, or student submission is no longer valid.");
   return {task:currentTask.data(),submission:submission.data()};
  }
  if(input.action==="grade_history"){
   return db.runTransaction(async tx=>{
    const {submission}=await authorize(tx);
    const grade=await tx.get(gradeRef);
    if(!grade.exists)return {entries:[],limitReached:false};
    const data=grade.data();
    if(data.schoolId!==ctx.schoolId||data.taskId!==taskId||data.studentUid!==studentUid||
       data.offeringId!==offeringId||data.personId!==submission.personId)
      deny("permission-denied","Grade history is outside the verified review context.");
    const page=await tx.get(gradeRef.collection("revisions").limit(201));
    if(page.size>=201)return {entries:[],limitReached:true};
    return {entries:require("./school-grade-revision-history.js").nativeRevisionRows(page.docs,{
      schoolId:ctx.schoolId,taskId,studentUid,offeringId,personId:submission.personId
    }),limitReached:false};
   });
  }
  if(input.action==="get_draft"){
   const grant=await grantRef.get();
   if(!ctx.platformOverride&&(!grant.exists||grant.data().status!=="active"||
      grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid))
    deny("permission-denied","This task's grading rights are not assigned to you.");
   const [submission,grade]=multiple?await db.runTransaction(async tx=>{
    await authorize(tx);return Promise.all([tx.get(submissionRef),tx.get(gradeRef)]);
   }):await Promise.all([submissionRef.get(),gradeRef.get()]);
   if(!submission.exists||submission.data().schoolId!==ctx.schoolId||
      submission.data().taskId!==taskId||submission.data().studentUid!==studentUid)
    deny("not-found","Student submission is unavailable.");
   if(multiple&&grade.exists&&(grade.data().schoolId!==ctx.schoolId||grade.data().taskId!==taskId||grade.data().offeringId!==offeringId||grade.data().personId!==submission.data().personId||grade.data().studentUid!==studentUid||grade.data().evidenceType!==source||grade.data().submissionVersion!==submission.data().currentVersion||grade.data().submissionDigest!==submission.data().submissionDigest))
    deny("data-loss","Multiple-answer grade requires evidence reconciliation.");
   return {taskId,studentUid,evidenceType:source,currentVersion:submission.data().currentVersion,
    grade:grade.exists&&grade.data().schoolId===ctx.schoolId?{
      status:grade.data().status,evidenceType:grade.data().evidenceType||source,
      gradeSchema:grade.data().gradeSchema||"rubric_v1",criteria:Array.isArray(grade.data().criteria)?grade.data().criteria:[],
      awarded:grade.data().awarded,total:grade.data().total,
      pending:grade.data().pending,feedback:grade.data().feedback,
      reviewSuggested:grade.data().status==="draft"&&(grade.data().reviewSuggested===true||source==="github"||grade.data().awarded===0),
      draftSource:grade.data().draftSource||"teacher",
      version:grade.data().submissionVersion,revision:grade.data().revision,
      publishedAt:grade.data().publishedAt?.toMillis?.()||null,
      lastCorrectedAt:grade.data().lastCorrectedAt?.toMillis?.()||null
    }:null};
  }
  if(["save_draft","auto_check"].includes(input.action)){
   const autoCheck=input.action==="auto_check";
   if(autoCheck&&!objective)deny("invalid-argument","Automatic checking is only available for objective assessments.");
   if(multiple&&(!Number.isSafeInteger(input.expectedGradeRevision)||input.expectedGradeRevision<0))deny("invalid-argument","Confirm the current grade revision before checking or saving.");
   if(multiple&&!autoCheck&&input.draftSource!==undefined&&input.draftSource!=="teacher")deny("invalid-argument","Multiple-answer review requires teacher scoring; AI grading is not available.");
   const submissionVersion=input.submissionVersion;
   if(!Number.isInteger(submissionVersion)||submissionVersion<1)
    deny("invalid-argument","Choose the current frozen submission version.");
   const feedback=String(input.feedback||"").trim();
   if(feedback.length>5000)deny("invalid-argument","Teacher feedback is too long.");
   const draftSource=autoCheck?"auto_checker":DRAFT_SOURCES.has(String(input.draftSource||""))?String(input.draftSource):"teacher";
   const artifactReviewNote=validatedBulkLinkReview(source,input);
   const auditRef=db.collection(prefix+"grade_audit").doc();
   await db.runTransaction(async tx=>{
    const {task,submission}=await authorize(tx);
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    const grade=await tx.get(gradeRef);
    if(grade.exists&&grade.data().gradeSchema==="legacy_scalar_v1")
     deny("failed-precondition","This imported historical grade has no saved rubric breakdown. Reconstruct the breakdown without changing its historical score before editing the draft.");
    if(input.expectedGradeRevision!==undefined&&(!Number.isInteger(input.expectedGradeRevision)||input.expectedGradeRevision<0||
       (grade.exists?Number(grade.data().revision||1):0)!==input.expectedGradeRevision))
     deny("failed-precondition","Grade changed since review. Reload before saving.");
    if(input.expectedDraftRevision!==undefined&&(!Number.isInteger(input.expectedDraftRevision)||input.expectedDraftRevision<1||
       !grade.exists||grade.data().status!=="draft"||grade.data().revision!==input.expectedDraftRevision))
     deny("failed-precondition","The draft changed during re-evaluation. Reload before replacing it.");
    if((autoCheck||input.onlyIfUngraded===true)&&grade.exists)
     deny("failed-precondition","This submission already has a saved grade. Bulk evaluation cannot replace an existing private or published grade.");
    if(grade.exists&&grade.data().status==="published")
     deny("failed-precondition","Published grades require a formal correction workflow.");
    if(!gradeable(submission))
     deny("failed-precondition",source==="github"?
       "Student-submitted GitHub commits are required before grading; a teacher-only discovery is not a submission.":
       source==="studio"?"Only the currently submitted Studio revision may be graded.":
       "Only the currently submitted assessment response may be graded.");
    if(submission.currentVersion!==submissionVersion)
     deny("failed-precondition","Student resubmitted. Refresh the frozen submission before grading.");
    const snapshot=await tx.get(submissionRef.collection("versions").doc(String(submissionVersion)));
    if(!verifyFrozenBinding(snapshot,submission,submissionVersion))
     deny("failed-precondition","The frozen assessment evidence changed, is missing, or belongs to another submission context.");
    let scores,automaticKeyRevision=null;
    if(autoCheck){
     const privateTask=await tx.get(db.doc(prefix+"assessment_private/"+taskId));
     const key=privateTask.exists?privateTask.data():null;
     if(!key||key.schoolId!==ctx.schoolId||key.taskId!==taskId||
        key.blueprintId!==task.blueprintId||key.blueprintRevision!==task.blueprintRevision)
      deny("failed-precondition","The frozen teacher answer key is unavailable.");
     scores=multiple?checkedMultipleAnswerScores(task.multipleAnswerQuestions,key.multipleAnswerKey,snapshot.data().payload.answers,task.rubric):checkedObjectiveScores(source,objectiveQuestions(task),objectiveKey(source,key),snapshot.data().payload.answers,task.rubric);
     if(source===IDENTIFICATION_SOURCE)automaticKeyRevision=key.identificationKeyRevision??1;
    }else scores=validateScores(input.criteria,task.rubric);
    if(objective)assertChoiceGradeCapacity(scores.criteria);
    const revision=grade.exists?(grade.data().revision||0)+1:1;
    if(grade.exists&&grade.data().status!=="draft")
     deny("failed-precondition","Only an unpublished draft may be revised.");
    const now=FieldValue.serverTimestamp();
    const values={schoolId:ctx.schoolId,taskId,offeringId,
     personId:submission.personId,studentUid,reviewerUid:ctx.uid,
     evidenceType:source,submissionId:submissionRef.id,submissionVersion,submissionDigest:evidenceDigest(submission),
     gradeSchema:"rubric_v1",criteria:scores.criteria,awarded:scores.awarded,pending:scores.pending,total:scores.total,
     feedback,draftSource,status:"draft",revision,updatedAt:now,
     ...(automaticKeyRevision!==null?{identificationKeyRevision:automaticKeyRevision}:{}),
     reviewSuggested:source==="github"||scores.pending>0||scores.awarded===0||input.reviewSuggested===true,
     ...(source==="link"&&(input.onlyIfUngraded===true||input.expectedDraftRevision!==undefined)?{
       linkedArtifactReviewedByUid:ctx.uid,linkedArtifactReviewNote:artifactReviewNote
     }:{})};
    if(grade.exists)tx.update(gradeRef,values);
    else tx.create(gradeRef,{...values,createdAt:now});
    // Saving any Studio score, including a zero or incomplete draft, locks
    // the exact evidence. A later student revision requires teacher reopening.
    if(source==="studio")tx.update(submissionRef,{status:"reviewed",reviewedByUid:ctx.uid,
      reviewedVersion:submissionVersion,updatedAt:now});
    tx.create(gradeRef.collection("revisions").doc(String(revision)),{
     ...values,createdAt:now,action:autoCheck?"objective_draft_checked":"teacher_draft_saved"
    });
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,studentUid,actorUid:ctx.uid,
     action:autoCheck?"objective_grade_checked":"grade_draft_saved",revision,createdAt:now,
     ...(source==="link"&&(input.onlyIfUngraded===true||input.expectedDraftRevision!==undefined)?{
       linkedArtifactReviewedByUid:ctx.uid,linkedArtifactReviewNote:artifactReviewNote
     }:{})});
   });
   return {taskId,studentUid,status:"draft"};
  }
  if(["convert_legacy_scalar","convert_legacy_published"].includes(input.action)){
   const expectedRevision=input.expectedRevision;
   if(!Number.isInteger(expectedRevision)||expectedRevision<1)
    deny("invalid-argument","The imported grade revision is required.");
   const reason=String(input.reason||"").trim();
   if(reason.length<12||reason.length>2000)
    deny("invalid-argument","Explain the historical rubric reconstruction in 12–2,000 characters.");
   const auditRef=db.collection(prefix+"grade_audit").doc();
   let result;
   await db.runTransaction(async tx=>{
    const {task,submission}=await authorize(tx);
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    const grade=await tx.get(gradeRef);
    if(!grade.exists||!["draft","published"].includes(grade.data().status)||
       grade.data().gradeSchema!=="legacy_scalar_v1")
     deny("failed-precondition","Only an imported scalar grade can use historical rubric reconstruction.");
    const previous=grade.data(),published=previous.status==="published";
    if(previous.revision!==expectedRevision)
     deny("failed-precondition","This historical grade changed. Reload it before reconstructing the rubric.");
    if(previous.evidenceType!==source||previous.submissionVersion!==submission.currentVersion||
       previous.submissionDigest!==evidenceDigest(submission))
     deny("failed-precondition","The historical grade is no longer bound to the current frozen evidence.");
    if(published&&submission.status!=="reviewed")
     deny("failed-precondition","Published historical grades require the reviewed frozen evidence version.");
    if(!published&&!gradeable(submission))
     deny("failed-precondition","The frozen evidence is no longer in a gradeable state.");
    const snapshot=await tx.get(submissionRef.collection("versions").doc(String(previous.submissionVersion)));
    if(!verifyFrozenBinding(snapshot,submission,previous.submissionVersion))
     deny("failed-precondition","The frozen historical evidence could not be verified against its submission context.");
    const scores=validateScores(input.criteria,task.rubric);
    if(scores.pending>0)
     deny("failed-precondition","Historical rubric reconstruction cannot leave pending points.");
    if(Math.abs(scores.awarded-Number(previous.awarded))>0.000001||
       Math.abs(scores.total-Number(previous.total))>0.000001)
     deny("failed-precondition","Rubric reconstruction must preserve the exact historical score and maximum. Reconstruct first, then use a separate grade edit or correction if the score must change.");
    const now=FieldValue.serverTimestamp(),revision=previous.revision+1;
    const converted={gradeSchema:"rubric_v1",criteria:scores.criteria,pending:0,
      revision,updatedAt:now,legacyScalarConvertedAt:now,legacyScalarConvertedByUid:ctx.uid};
    tx.update(gradeRef,converted);
    tx.create(gradeRef.collection("revisions").doc(String(revision)),{
      ...previous,...converted,status:previous.status,
      action:"legacy_grade_breakdown_converted",
      conversionReason:reason,previousRevision:expectedRevision,createdAt:now
    });
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,studentUid,actorUid:ctx.uid,
      action:"legacy_grade_breakdown_converted",reason,previousRevision:expectedRevision,
      revision,status:previous.status,awarded:previous.awarded,total:previous.total,createdAt:now});
    result={taskId,studentUid,status:previous.status,revision,awarded:previous.awarded,
      total:previous.total,converted:true};
   });
   return result;
  }
  if(input.action==="correct_published"){
   const expectedRevision=input.expectedRevision;
   if(!Number.isInteger(expectedRevision)||expectedRevision<1)
    deny("invalid-argument","The currently published grade revision is required.");
   const reason=String(input.reason||"").trim();
   if(reason.length>2000)deny("invalid-argument","Correction note is too long.");
   const feedback=String(input.feedback||"").trim();
   if(feedback.length>5000)deny("invalid-argument","Teacher feedback is too long.");
   const auditRef=db.collection(prefix+"grade_audit").doc();
   let result,notificationUid=null;
   await db.runTransaction(async tx=>{
    const {task,submission}=await authorize(tx);
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    const grade=await tx.get(gradeRef);
    if(!grade.exists||grade.data().status!=="published")
     deny("failed-precondition","Only a published grade may use the correction workflow.");
    const previous=grade.data();
    if(multiple){assertChoiceRelease(task);if(!task.choiceResultsReleasedAt)deny("failed-precondition","Multiple-answer results have not been released.");assertMultipleAnswerGradeReady(previous,task,submission);}
    if(previous.gradeSchema==="legacy_scalar_v1")
     deny("failed-precondition","This imported historical grade has no saved criterion breakdown. Convert its rubric breakdown without changing the historical total before using the correction workflow.");
    if(previous.revision!==expectedRevision)
     deny("failed-precondition","This published grade changed. Reload it before recording a correction.");
    if(previous.evidenceType!==source||previous.submissionVersion!==submission.currentVersion||
       previous.submissionDigest!==evidenceDigest(submission)||
       submission.status!=="reviewed")
     deny("failed-precondition","The published grade is no longer bound to the current reviewed submission.");
    const snapshot=await tx.get(submissionRef.collection("versions").doc(String(previous.submissionVersion))),
      studentPerson=await tx.get(db.doc(prefix+"people/"+checkId(submission.personId,"Student person",128)));
    if(!verifyFrozenBinding(snapshot,submission,previous.submissionVersion))
     deny("failed-precondition","The frozen student evidence could not be verified against its submission context.");
    if(!studentPerson.exists||studentPerson.data().schoolId!==ctx.schoolId||
       studentPerson.data().kind!=="student"||studentPerson.data().status!=="active"||
       typeof studentPerson.data().authUid!=="string")
     deny("failed-precondition","The student's current verified account is unavailable for grade correction.");
    notificationUid=studentPerson.data().authUid;
    const scores=validateScores(input.criteria,task.rubric);
    if(objective)assertChoiceGradeCapacity(scores.criteria);
    if(scores.pending>0)
     deny("failed-precondition","Published-grade corrections cannot leave pending rubric points.");
    const now=FieldValue.serverTimestamp(),revision=previous.revision+1;
    const corrected={gradeSchema:"rubric_v1",criteria:scores.criteria,awarded:scores.awarded,pending:0,total:scores.total,
      feedback,revision,updatedAt:now,lastCorrectedAt:now,lastCorrectedByUid:ctx.uid};
    tx.update(gradeRef,corrected);
    tx.create(gradeRef.collection("revisions").doc(String(revision)),{
      ...previous,...corrected,status:"published",action:"grade_corrected",
      correctionReason:reason||null,previousRevision:expectedRevision,createdAt:now
    });
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,studentUid,actorUid:ctx.uid,
      action:"grade_corrected",reason:reason||null,previousRevision:expectedRevision,revision,createdAt:now});
    result={taskId,studentUid,status:"published",revision,
      awarded:scores.awarded,total:scores.total,corrected:true};
   });
   await writeSchoolNotification({
     db,schoolId:ctx.schoolId,uid:notificationUid,
     id:"grade_corrected_"+taskId+"_"+String(result.revision),
     title:"Published grade updated",
     body:(task.data().title||"Assessment")+" · your teacher recorded a reviewed grade correction.",
     type:"grade",sourceId:taskId,target:"student-assessments.html"
   }).catch(()=>{});
   return result;
  }
  if(input.action==="publish"){
   const auditRef=db.collection(prefix+"grade_audit").doc();
   let result,notificationUid=null;
   await db.runTransaction(async tx=>{
    const {task,submission}=await authorize(tx);
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    assertChoiceRelease(task);
    const grade=await tx.get(gradeRef);
    if(!grade.exists||grade.data().status!=="draft")
     deny("failed-precondition","Save and review an unpublished grade draft before publication.");
    const data=grade.data();
    if(multiple){
     if(!Number.isSafeInteger(input.expectedGradeRevision)||input.expectedGradeRevision<1)deny("invalid-argument","Confirm the reviewed grade revision before publication.");
     if(data.schoolId!==ctx.schoolId||data.offeringId!==offeringId)deny("permission-denied","Grade is outside the verified assessment context.");
     assertMultipleAnswerGradeReady(data,task,submission);
    }
    if(input.expectedGradeRevision!==undefined&&(!Number.isInteger(input.expectedGradeRevision)||data.revision!==input.expectedGradeRevision))
     deny("failed-precondition","Grade changed since review. Reload before publishing.");
    if(!gradeable(submission))
     deny("failed-precondition","Student evidence is no longer in an approved grading state; refresh before publishing.");
    if(data.evidenceType!==source||data.submissionVersion!==submission.currentVersion||
       data.submissionDigest!==evidenceDigest(submission)||
       data.studentUid!==studentUid||data.taskId!==taskId)
     deny("failed-precondition","The grade draft is stale relative to the student's frozen submission.");
    if(data.pending>0)deny("failed-precondition","Resolve pending rubric points before publishing a final grade.");
    const snapshot=await tx.get(submissionRef.collection("versions").doc(String(data.submissionVersion))),
      studentPerson=await tx.get(db.doc(prefix+"people/"+checkId(submission.personId,"Student person",128)));
    if(!verifyFrozenBinding(snapshot,submission,data.submissionVersion))
     deny("failed-precondition","The frozen student evidence could not be verified against its submission context.");
    if(!studentPerson.exists||studentPerson.data().schoolId!==ctx.schoolId||
       studentPerson.data().kind!=="student"||studentPerson.data().status!=="active"||
       typeof studentPerson.data().authUid!=="string")
     deny("failed-precondition","The student's current verified account is unavailable for grade publication.");
    notificationUid=studentPerson.data().authUid;
    const now=FieldValue.serverTimestamp(),revision=data.revision+1;
    if(objective&&!task.choiceResultsReleasedAt)
     tx.update(taskRef,{choiceResultsReleasedAt:now,choiceResultsReleasedByUid:ctx.uid});
    tx.update(gradeRef,{status:"published",publishedAt:now,publishedByUid:ctx.uid,
      revision,updatedAt:now});
    tx.update(submissionRef,{status:"reviewed",reviewedByUid:ctx.uid,
      reviewedVersion:data.submissionVersion,updatedAt:now});
    tx.create(gradeRef.collection("revisions").doc(String(revision)),{
     ...data,status:"published",revision,publishedAt:now,publishedByUid:ctx.uid,
     action:"grade_published",createdAt:now
    });
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,studentUid,actorUid:ctx.uid,
      action:"grade_published",revision,createdAt:now});
    result={taskId,studentUid,status:"published",awarded:data.awarded,total:data.total,revision};
   });
   await writeSchoolNotification({
     db,schoolId:ctx.schoolId,uid:notificationUid,
     id:"grade_published_"+taskId+"_"+String(result.awarded)+"_"+String(result.total),
     title:"Grade published",
     body:(task.data().title||"Assessment")+" · your reviewed result is now available.",
     type:"grade",sourceId:taskId,target:"student-assessments.html"
   }).catch(()=>{});
   return result;
  }
  deny("invalid-argument","Unknown Gradebook operation.");
 };
}
module.exports={createSchoolGradebookService,multipleAnswerGradebookAllowed,assertMultipleAnswerGradeReady,validateScores,validatedBulkLinkReview,githubHasSubmission};
