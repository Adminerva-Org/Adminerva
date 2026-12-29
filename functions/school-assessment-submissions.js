"use strict";
/**
 * General school assessment submissions for non-repository academic work.
 * Text and link responses use immutable versions and the same reviewed-grade
 * lifecycle as Studio and GitHub evidence.
 */
const {FieldValue,Timestamp}=require("firebase-admin/firestore");
const {createHash}=require("node:crypto");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {assertOfferingGradeWritable}=require("./school-grade-write-fence.js");
const {rowKey,checkId}=require("./school-academics.js");
const {writeSchoolNotification}=require("./school-notifications.js");
const {studentAccountUids,studentRecordUidAllowed}=require("./student-account-history.js");

function deny(code,message){throw new TenantAccessError(code,message)}
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const {SOURCE:CHOICE_SOURCE,IDENTIFICATION_SOURCE,MATCHING_SOURCE,isObjectiveSource,objectiveQuestions,objectiveKey,normalizeObjectiveAnswers,checkedObjectiveScores,normalizeMultipleAnswerResponses,checkedMultipleAnswerScores}=require("./multiple-choice-assessment.js");
const GENERAL_SOURCES=new Set(["text","link",CHOICE_SOURCE,IDENTIFICATION_SOURCE,MATCHING_SOURCE]);
const {singleSubmission,courseworkResubmission}=require("./assessment-submission-policy.js");

// Multiple-answer codecs are prepared here before the source is registered.
// The callable's GENERAL_SOURCES allowlist remains the authority for access.
function normalizeMultipleAnswerPayload(input,questions){
  if(!input||typeof input!=="object"||Array.isArray(input))
    deny("invalid-argument","Invalid multiple-answer payload.");
  const payload={answers:normalizeMultipleAnswerResponses(questions,input.answers)};
  if(Buffer.byteLength(JSON.stringify(payload),"utf8")>96*1024)
    deny("invalid-argument","The multiple-answer response exceeds the storage budget.");
  return payload;
}
function normalizePayload(source,input={},questions){
  if(source==="multiple_answer")return normalizeMultipleAnswerPayload(input,questions);
  if(isObjectiveSource(source))return {answers:normalizeObjectiveAnswers(source,questions,input.answers)};
  if(source==="text"){
    const response=String(input.response||"").trim();
    if(!response)deny("invalid-argument","Enter your response before submitting.");
    if(response.length>50000)deny("invalid-argument","Written responses are limited to 50,000 characters.");
    return {response};
  }
  if(source==="link"){
    const raw=String(input.url||"").trim();
    let url;
    try{url=new URL(raw);}catch{deny("invalid-argument","Enter a valid submission link.");}
    if(url.protocol!=="https:")deny("invalid-argument","Submission links must use HTTPS.");
    if(url.username||url.password)deny("invalid-argument","Submission links cannot contain embedded credentials.");
    const note=String(input.note||"").trim();
    if(note.length>10000)deny("invalid-argument","Submission notes are limited to 10,000 characters.");
    return {url:url.href,note};
  }
  deny("invalid-argument","This assessment submission type is not supported by the general response service.");
}
// Drafts accept incomplete answers, unlike the submitted immutable payload.
function normalizeDraftPayload(source,input={},questions){
  if(source==="multiple_answer")return normalizeMultipleAnswerPayload(input,questions);
  if(isObjectiveSource(source))return {answers:normalizeObjectiveAnswers(source,questions,input.answers)};
  if(source==="text"){
    const response=String(input.response??"");
    if(response.length>50000)deny("invalid-argument","Written drafts are limited to 50,000 characters.");
    return {response};
  }
  if(source==="link"){
    const url=String(input.url??""),note=String(input.note??"");
    if(url.length>4096||note.length>10000)
      deny("invalid-argument","The link draft exceeds the URL or note limit.");
    return {url,note};
  }
  deny("invalid-argument","Only written and link responses support this draft.");
}
function digestSubmission(source,payload){
  // Evidence verification hashes the stored bytes/shape as-is. Do not normalize
  // a stored payload here: reordered or changed evidence must remain detectable.
  if(!GENERAL_SOURCES.has(source)&&source!=="multiple_answer")throw Error("Unsupported general assessment source.");
  return createHash("sha256").update(JSON.stringify({source,payload})).digest("hex");
}
function extensionTimestamp(value){
  if(value===undefined||value===null||value==="")return null;
  if(typeof value!=="string"||!/(Z|[+-]\d\d:\d\d)$/.test(value))
    deny("invalid-argument","Revision extension must include an explicit timezone.");
  const millis=Date.parse(value);
  if(!Number.isFinite(millis)||millis<=Date.now()||millis>Date.now()+30*86400000)
    deny("invalid-argument","Choose a future revision deadline no more than 30 days from now.");
  return Timestamp.fromMillis(millis);
}

// Internal integration capability. Production callable composition supplies no
// capability; neither task metadata alone nor request data can enable it.
function multipleAnswerTransactionAllowed(task,schoolId,enabled){
 if(typeof enabled!=="function"||task?.schoolId!==schoolId||task.submissionSource!=="multiple_answer"||
    task.multipleAnswerLifecycleVersion!==1||task.submissionPolicy?.version!==1||
    !["single","coursework"].includes(task.submissionPolicy.mode)||task.manualOpenRequired===true||
    !["active","closed","archived","cancelled"].includes(task.lifecycle))return false;
 const opens=task.opensAt?.toMillis?.(),due=task.dueAt?.toMillis?.();
 return Number.isFinite(opens)&&Number.isFinite(due)&&opens<due&&
  (task.allowLateSubmissions===undefined||typeof task.allowLateSubmissions==="boolean")&&enabled(schoolId)===true;
}
function createSchoolAssessmentSubmissionService({db,multipleAnswerTransactionEnabled=null}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({db,request,schoolId:input.schoolId});
  const taskId=checkId(input.taskId,"Assessment task",128);
  const prefix="schools/"+ctx.schoolId+"/";
  const taskRef=db.doc(prefix+"assessments/"+taskId);
  const memberRef=db.doc(prefix+"memberships/"+ctx.uid);
  const schoolRef=db.doc("platform_schools/"+ctx.schoolId);
  const collection=db.collection(prefix+"assessment_submissions");
  const task=await taskRef.get();
  if(!task.exists||task.data().schoolId!==ctx.schoolId||task.data().status!=="deployed"||
     !(GENERAL_SOURCES.has(task.data().submissionSource)||multipleAnswerTransactionAllowed(task.data(),ctx.schoolId,multipleAnswerTransactionEnabled)))
    deny("not-found","This general assessment is unavailable.");
  const taskData=task.data(),source=taskData.submissionSource,offeringId=taskData.offeringId;
  const multiple=source==="multiple_answer",objective=isObjectiveSource(source)||multiple;
  const responseQuestions=assessment=>multiple?assessment.multipleAnswerQuestions:objectiveQuestions(assessment);
  function validateCurrentResponse(assessment,payload,digest){
   if(multiple){
    if(!multipleAnswerTransactionAllowed(assessment,ctx.schoolId,multipleAnswerTransactionEnabled))
     deny("failed-precondition","The multiple-answer assessment capability changed.");
    const normalized=normalizeMultipleAnswerPayload(payload,responseQuestions(assessment));
    if(digestSubmission(source,normalized)!==digest)
     deny("failed-precondition","The frozen response order changed. Reload the assessment.");
   }else normalizeObjectiveAnswers(source,responseQuestions(assessment),payload.answers);
  }

  async function verifyMembership(tx,role){
    const [school,member]=await Promise.all([tx.get(schoolRef),tx.get(memberRef)]);
    if(!school.exists||!["active","pilot"].includes(school.data().state)||!member.exists||
       member.data().schoolId!==ctx.schoolId||member.data().status!=="active"||
       !Array.isArray(member.data().roles)||!member.data().roles.includes(role))
      deny("permission-denied","Your verified school permission changed. Refresh before continuing.");
    return member.data();
  }
  async function verifyStudentRead(){
    if(!ctx.roles.includes("student"))deny("permission-denied","Student submission access is required.");
    const [member,school]=await Promise.all([memberRef.get(),schoolRef.get()]);
    if(!member.exists||member.data().status!=="active"||
       member.data().schoolId!==ctx.schoolId||
       !Array.isArray(member.data().roles)||!member.data().roles.includes("student")||
       !school.exists||!["active","pilot"].includes(school.data().state))
      deny("permission-denied","Your active school student membership is required.");
    const personId=member.data()?.personId;
    if(typeof personId!=="string")deny("failed-precondition","Link your verified school person record first.");
    checkId(personId,"Person ID",128);
    const [person,enrollment]=await Promise.all([
      db.doc(prefix+"people/"+personId).get(),
      db.doc(prefix+"enrollments/"+rowKey(personId,offeringId)).get()
    ]);
    if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().authUid!==ctx.uid||
       person.data().kind!=="student"||person.data().status!=="active"||
       !enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||
       enrollment.data().personId!==personId||enrollment.data().offeringId!==offeringId||
       enrollment.data().status!=="active")
      deny("permission-denied","You are not actively enrolled in this course offering.");
    return {member:member.data(),personId,person:person.data()};
  }

  const currentSubmissionId=hash(ctx.schoolId,taskId,ctx.uid),
    currentSubmissionRef=collection.doc(currentSubmissionId);
  async function resolveStudentSubmission(personId,personData,read=ref=>ref.get()){
    const candidates=studentAccountUids(personData,ctx.uid).map(uid=>{
      const submissionId=hash(ctx.schoolId,taskId,uid);
      return {uid,submissionId,ref:collection.doc(submissionId)};
    }),docs=await Promise.all(candidates.map(row=>read(row.ref))),
      existing=candidates.map((row,index)=>({...row,doc:docs[index]})).filter(row=>row.doc.exists);
    for(const row of existing){
      const data=row.doc.data();
      if(data.schoolId!==ctx.schoolId||data.taskId!==taskId||data.offeringId!==offeringId||
         data.personId!==personId||!studentRecordUidAllowed(personData,ctx.uid,data.studentUid)||
         ((source===MATCHING_SOURCE||multiple)&&data.submissionSource!==source))
        deny("data-loss","A submission in this recovered account history does not match the canonical student.");
    }
    if(existing.length>1)
      deny("failed-precondition","Multiple submissions exist for this student and assessment across recovered accounts. Ask an administrator to reconcile them before continuing.");
    return existing[0]||{uid:ctx.uid,submissionId:currentSubmissionId,ref:currentSubmissionRef,doc:docs[0]};
  }

  // Read all canonical account aliases, including draft grades. In write
  // transactions this prevents racing a teacher grade save or publication.
  async function hasSavedGrade(person,read=ref=>ref.get()){
    const grades=await Promise.all(studentAccountUids(person,ctx.uid).map(uid=>read(db.doc(prefix+"student_grades/"+hash(taskId,uid)))));
    return grades.some(grade=>grade.exists);
  }
  async function canResubmit(assessment,head,person,read){
    return courseworkResubmission(assessment,head,false)&&!await hasSavedGrade(person,read);
  }
  if(input.action==="my_status"){
    if(taskData.published!==true)deny("not-found","This assessment is not published to students.");
    const {personId,person}=await verifyStudentRead(),
      located=await resolveStudentSubmission(personId,person),current=located.doc;
    if(!current.exists)return {taskId,submitted:false,status:"not_submitted",version:0};
    const data=current.data();
    if(data.schoolId!==ctx.schoolId||data.taskId!==taskId||
       !studentRecordUidAllowed(person,ctx.uid,data.studentUid)||
       data.personId!==personId||data.offeringId!==offeringId)
      deny("permission-denied","Stored submission belongs to a different school context.");
    return {taskId,submissionId:located.submissionId,submitted:true,canResubmit:await canResubmit(taskData,data,person),status:data.status,version:data.currentVersion,
      currentVersion:data.currentVersion,submissionSource:source,payload:data.payload||{},
      ...(objective?{submittedAt:data.submittedAt?.toMillis?.()||null}:{}),
      requestMessage:data.status==="reopened"?data.revisionRequestMessage||"":"",
      revisionDueAt:data.status==="reopened"?data.revisionDueAt?.toMillis?.()||null:null};
  }

  if(input.action==="get_draft"){
    if(taskData.published!==true)deny("not-found","This assessment is not published to students.");
    const {personId,person}=await verifyStudentRead();
    const located=await resolveStudentSubmission(personId,person),
      current=located.doc,
      draftRef=db.doc(prefix+"assessment_response_drafts/"+hash(ctx.schoolId,taskId,personId)),
      draft=await draftRef.get();
    if(current.exists&&(current.data().schoolId!==ctx.schoolId||
       current.data().taskId!==taskId||!studentRecordUidAllowed(person,ctx.uid,current.data().studentUid)||
       current.data().personId!==personId||current.data().offeringId!==offeringId))
      deny("permission-denied","The existing assessment submission has a different owner.");
    const version=current.exists?Number(current.data().currentVersion||0):0;
    const submitted=current.exists&&(singleSubmission(taskData)||(current.data().status!=="reopened"&&!await canResubmit(taskData,current.data(),person)));
    if(!draft.exists||submitted)return {taskId,revision:0,payload:null,
      submissionVersion:version,submitted:Boolean(submitted)};
    const row=draft.data();
    if(row.schoolId!==ctx.schoolId||row.taskId!==taskId||!studentRecordUidAllowed(person,ctx.uid,row.studentUid)||
       row.personId!==personId||row.offeringId!==offeringId||
       row.submissionSource!==source)
      deny("permission-denied","The stored draft belongs to a different school context.");
    if(row.submissionVersion!==version)return {taskId,revision:0,payload:null,
      submissionVersion:version,submitted:false};
    return {taskId,revision:row.revision,payload:row.payload,
      submissionVersion:version,updatedAt:row.updatedAt?.toMillis?.()||null,submitted:false};
  }

  if(input.action==="save_draft"){
    if(!ctx.roles.includes("student"))deny("permission-denied","Student draft access is required.");
    const payload=normalizeDraftPayload(source,input,responseQuestions(taskData)),digest=digestSubmission(source,payload);
    const expectedRevision=Number(input.expectedRevision);
    const baseSubmissionVersion=Number(input.submissionVersion);
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||
       !Number.isSafeInteger(baseSubmissionVersion)||baseSubmissionVersion<0)
      deny("invalid-argument","The last confirmed draft and submission versions are required.");
    let receipt;
    await db.runTransaction(async tx=>{
      const member=await verifyMembership(tx,"student");
      const personId=checkId(member.personId,"Student person ID",128);
      const [currentTask,person,enrollment]=await Promise.all([
        tx.get(taskRef),
        tx.get(db.doc(prefix+"people/"+personId)),
        tx.get(db.doc(prefix+"enrollments/"+rowKey(personId,offeringId)))
      ]);
      if(!person.exists)deny("permission-denied","Student identity changed.");
      const located=await resolveStudentSubmission(personId,person.data(),ref=>tx.get(ref)),
        submission=located.doc,
        draftRef=db.doc(prefix+"assessment_response_drafts/"+hash(ctx.schoolId,taskId,personId)),
        draft=await tx.get(draftRef);
      if(!currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||
         currentTask.data().status!=="deployed"||currentTask.data().submissionSource!==source||
         currentTask.data().offeringId!==offeringId||currentTask.data().published!==true)
        deny("failed-precondition","This assessment is no longer accepting draft changes.");
      if(!person.exists||person.data().schoolId!==ctx.schoolId||
         person.data().kind!=="student"||person.data().status!=="active"||
         person.data().authUid!==ctx.uid||
         !enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||
         enrollment.data().personId!==personId||enrollment.data().offeringId!==offeringId||
         enrollment.data().status!=="active")
        deny("permission-denied","Student identity or enrollment changed.");
      if(submission.exists&&(submission.data().schoolId!==ctx.schoolId||
         submission.data().taskId!==taskId||!studentRecordUidAllowed(person.data(),ctx.uid,submission.data().studentUid)||
         submission.data().personId!==personId||submission.data().offeringId!==offeringId))
        deny("permission-denied","Existing submission belongs to a different school context.");
      const assessment=currentTask.data(),lifecycle=assessment.lifecycle||"active";
      if(objective){
       validateCurrentResponse(assessment,payload,digest);
       if(assessment.choiceResultsReleasedAt)deny("failed-precondition","Results were released. This assessment is final.");
      }
      const revisionOpen=submission.exists&&submission.data().status==="reopened"&&!singleSubmission(assessment);
      const repeat=submission.exists&&await canResubmit(assessment,submission.data(),person.data(),ref=>tx.get(ref));
      if(["archived","cancelled"].includes(lifecycle)||(lifecycle==="closed"&&!revisionOpen)||
         (submission.exists&&!revisionOpen&&!repeat))
        deny("failed-precondition","This response is no longer editable.");
      const now=Date.now(),extension=revisionOpen?submission.data().revisionDueAt?.toMillis?.()||0:0;
      if(now<assessment.opensAt.toMillis()||
         (assessment.allowLateSubmissions!==true&&now>assessment.dueAt.toMillis()&&now>extension))
        deny("failed-precondition","The assessment draft window is closed. Keep your device copy and contact your teacher.");
      const submissionVersion=submission.exists?Number(submission.data().currentVersion||0):0;
      if(baseSubmissionVersion!==submissionVersion)
        deny("failed-precondition","A newer submission version exists. Reload before saving this draft.");
      const previous=draft.exists?draft.data():null;
      if(previous&&(previous.schoolId!==ctx.schoolId||previous.taskId!==taskId||
         !studentRecordUidAllowed(person.data(),ctx.uid,previous.studentUid)||previous.personId!==personId||
         previous.offeringId!==offeringId||previous.submissionSource!==source||
         previous.submissionVersion!==submissionVersion))
        deny("failed-precondition","The saved draft belongs to a different revision. Reload before continuing.");
      if(previous?.contentDigest===digest){
        receipt={taskId,revision:previous.revision,submissionVersion,unchanged:true};return;
      }
      if(multiple)await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
      const revision=previous?previous.revision+1:1;
      if((previous?.revision||0)!==expectedRevision)
        deny("failed-precondition","A newer cloud draft is already saved. Reopen the response editor to compare copies.");
      const document={schoolId:ctx.schoolId,taskId,offeringId,studentUid:ctx.uid,personId,
        submissionSource:source,submissionVersion,payload,contentDigest:digest,
        revision,updatedAt:FieldValue.serverTimestamp()};
      if(previous)tx.update(draftRef,document);
      else tx.create(draftRef,{...document,createdAt:FieldValue.serverTimestamp()});
      receipt={taskId,revision,submissionVersion,unchanged:false};
    });
    return receipt;
  }

  if(input.action==="submit"){
    if(taskData.published!==true)deny("not-found","This assessment is not published to students.");
    if(!ctx.roles.includes("student"))deny("permission-denied","Student submission access is required.");
    const payload=normalizePayload(source,input,responseQuestions(taskData)),digest=digestSubmission(source,payload);
    const auditRef=db.collection(prefix+"submission_audit").doc();
    let receipt;
    await db.runTransaction(async tx=>{
      const activeMember=await verifyMembership(tx,"student");
      const personId=activeMember.personId;
      if(typeof personId!=="string")deny("failed-precondition","Link your verified school person record first.");
      checkId(personId,"Person ID",128);
      const personRef=db.doc(prefix+"people/"+personId);
      const enrollmentRef=db.doc(prefix+"enrollments/"+rowKey(personId,offeringId));
      const [currentTask,person,enrollment]=await Promise.all([
        tx.get(taskRef),tx.get(personRef),tx.get(enrollmentRef)
      ]);
      const located=person.exists?
        await resolveStudentSubmission(personId,person.data(),ref=>tx.get(ref)):
        {submissionId:currentSubmissionId,ref:currentSubmissionRef,doc:await tx.get(currentSubmissionRef)},
        submissionId=located.submissionId,submissionRef=located.ref,current=located.doc;
      if(!currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||
         currentTask.data().submissionSource!==source||currentTask.data().status!=="deployed"||
         currentTask.data().published!==true||currentTask.data().offeringId!==offeringId)
        deny("failed-precondition","The assessment changed. Refresh before submitting.");
      if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().authUid!==ctx.uid||
         person.data().kind!=="student"||person.data().status!=="active"||
         !enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||
         enrollment.data().personId!==personId||enrollment.data().offeringId!==offeringId||
         enrollment.data().status!=="active")
        deny("permission-denied","Student identity or enrollment changed.");
      const assessment=currentTask.data(),nowMillis=Date.now(),lifecycle=assessment.lifecycle||"active",
        revisionOpen=current.exists&&current.data().status==="reopened"&&!singleSubmission(assessment);
      if(objective){
       validateCurrentResponse(assessment,payload,digest);
       // A lost response after commit must not create another version or be
       // misreported as unsaved just because a teacher checked/closed it.
       if(current.exists&&["submitted","reviewed"].includes(current.data().status)&&current.data().submissionDigest===digest){
        const prior=current.data();
        if(prior.schoolId!==ctx.schoolId||prior.taskId!==taskId||prior.offeringId!==offeringId||
           prior.personId!==personId||prior.submissionSource!==source||!studentRecordUidAllowed(person.data(),ctx.uid,prior.studentUid))
         deny("permission-denied","Stored response does not belong to this student.");
        // Confirm the immutable version, not merely the mutable submission head.
        // Recovery is read-only and remains available after a class grade freeze.
        if(!Number.isSafeInteger(prior.currentVersion)||prior.currentVersion<1)
         deny("data-loss","The confirmed submission version requires reconciliation.");
        const versionDoc=await tx.get(submissionRef.collection("versions").doc(String(prior.currentVersion)));
        const saved=versionDoc.data();
        if(!versionDoc.exists||!saved||saved.schoolId!==ctx.schoolId||saved.taskId!==taskId||
           saved.offeringId!==offeringId||saved.personId!==personId||saved.studentUid!==prior.studentUid||
           saved.submissionSource!==source||saved.version!==prior.currentVersion||
           saved.submissionDigest!==digest||!saved.payload||digestSubmission(source,saved.payload)!==digest)
         deny("data-loss","The immutable response could not be verified. Contact your teacher; no new submission was created.");
        receipt={submissionId,version:prior.currentVersion,status:prior.status,alreadyExisted:true};return;
       }
       if(assessment.choiceResultsReleasedAt)deny("failed-precondition","Results were released. This assessment is final.");
       // Never freeze an older device's response over a newer cloud draft.
       const expected=input.expectedDraftRevision;
       if(!Number.isSafeInteger(expected)||expected<0)
        deny("invalid-argument","Confirm the current cloud draft revision before submitting.");
       const draft=await tx.get(db.doc(prefix+"assessment_response_drafts/"+hash(ctx.schoolId,taskId,personId)));
       if(draft.exists){
        const d=draft.data();
        if(d.schoolId!==ctx.schoolId||d.taskId!==taskId||d.offeringId!==offeringId||
           d.personId!==personId||d.submissionSource!==source||!studentRecordUidAllowed(person.data(),ctx.uid,d.studentUid))
         deny("permission-denied","Stored draft does not belong to this response.");
       }
       if(draft.exists&&draft.data().submissionVersion!==(current.exists?Number(current.data().currentVersion||0):0))
        deny("failed-precondition","The saved draft belongs to a different submission version.");
       if((draft.exists?draft.data().revision:0)!==expected)
        deny("failed-precondition","A newer cloud draft exists. Reopen the response editor to compare copies before submitting.");
      }
      if(["archived","cancelled"].includes(lifecycle))
        deny("failed-precondition","This assessment is no longer accepting submissions.");
      if(lifecycle==="closed"&&!revisionOpen)
        deny("failed-precondition","This assessment is closed to new submissions.");
      const revisionDeadline=revisionOpen?current.data().revisionDueAt?.toMillis?.()||0:0;
      if(nowMillis<assessment.opensAt.toMillis()||
         (assessment.allowLateSubmissions!==true&&nowMillis>assessment.dueAt.toMillis()&&nowMillis>revisionDeadline))
        deny("failed-precondition","The assessment submission window is not open.");
      let version=1;
      if(current.exists){
        const prior=current.data();
        if(prior.schoolId!==ctx.schoolId||prior.taskId!==taskId||
           prior.personId!==personId||prior.offeringId!==offeringId||
           !studentRecordUidAllowed(person.data(),ctx.uid,prior.studentUid))
          deny("permission-denied","Stored submission belongs to another student identity.");
        if(prior.status==="submitted"&&prior.submissionDigest===digest){
          receipt={submissionId,version:prior.currentVersion,status:"submitted",alreadyExisted:true};return;
        }
        if(singleSubmission(assessment))deny("failed-precondition","Quizzes and exams accept only one final submission.");
        if(!revisionOpen){
          if(!await canResubmit(assessment,prior,person.data(),ref=>tx.get(ref)))
            deny("failed-precondition","This response is locked. Your teacher must request a revision before changes.");
          if(!Number.isSafeInteger(input.expectedSubmissionVersion)||input.expectedSubmissionVersion!==prior.currentVersion)
            deny("failed-precondition","A newer submission version exists. Reload before submitting.");
        }
        version=prior.currentVersion+1;
        if(assessment.submissionPolicy?.version===1&&version>30)
          deny("failed-precondition","The submission revision limit was reached. Contact your teacher.");
      }
      if(!current.exists&&input.expectedSubmissionVersion!==undefined&&input.expectedSubmissionVersion!==0)
        deny("failed-precondition","The submission history changed. Reload before submitting.");
      // Auto-check only newly deployed single-attempt objective tasks.
      // Coursework must not acquire a grade lock simply by submitting.
      // All reads precede writes; a failed/missing key leaves the hand-in
      // intact and the existing teacher bulk-check recovery path available.
      let automatic=null,automaticKeyRevision=null;
      if(objective&&singleSubmission(assessment)&&!current.exists&&
         submissionRef.id===currentSubmissionRef.id){
        const [key,hasGrade]=await Promise.all([
          tx.get(db.doc(prefix+"assessment_private/"+taskId)),
          hasSavedGrade(person.data(),ref=>tx.get(ref))
        ]);
        const frozenKey=key.exists?key.data():null;
        if(!hasGrade&&frozenKey?.schoolId===ctx.schoolId&&frozenKey.taskId===taskId&&
           frozenKey.blueprintId===assessment.blueprintId&&frozenKey.blueprintRevision===assessment.blueprintRevision&&
           typeof (assessment.reviewerUid||assessment.ownerUid)==="string"){
          try{automatic=multiple?checkedMultipleAnswerScores(responseQuestions(assessment),frozenKey.multipleAnswerKey,payload.answers,assessment.rubric):checkedObjectiveScores(source,responseQuestions(assessment),objectiveKey(source,frozenKey),payload.answers,assessment.rubric);if(source===IDENTIFICATION_SOURCE)automaticKeyRevision=frozenKey.identificationKeyRevision??1;}
          catch(error){if(!(error instanceof TenantAccessError))throw error;}
        }
      }
      await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
      const when=FieldValue.serverTimestamp();
      const immutable={schoolId:ctx.schoolId,taskId,offeringId,studentUid:ctx.uid,personId,
        submissionSource:source,payload,submissionDigest:digest,version,submittedAt:when};
      tx.create(submissionRef.collection("versions").doc(String(version)),immutable);
      if(current.exists){
        const prior=current.data(),previousStudentUids=[...new Set([
          ...(Array.isArray(prior.previousStudentUids)?prior.previousStudentUids:[]),
          ...(prior.studentUid&&prior.studentUid!==ctx.uid?[prior.studentUid]:[])
        ])].slice(-20);
        tx.update(submissionRef,{...immutable,status:"submitted",currentVersion:version,
          previousStudentUids,revisionRequestMessage:null,revisionDueAt:null,
          reviewedAt:null,reviewedByUid:null,updatedAt:when});
      }else{
        tx.create(submissionRef,{...immutable,status:"submitted",currentVersion:version,
          createdAt:when,updatedAt:when});
      }
      if(automatic){
        const gradeRef=db.doc(prefix+"student_grades/"+hash(taskId,ctx.uid));
        const values={schoolId:ctx.schoolId,taskId,offeringId,personId,studentUid:ctx.uid,
          reviewerUid:assessment.reviewerUid||assessment.ownerUid,evidenceType:source,
          submissionId,submissionVersion:version,submissionDigest:digest,gradeSchema:"rubric_v1",
          ...automatic,...(automaticKeyRevision!==null?{identificationKeyRevision:automaticKeyRevision}:{}),feedback:"",draftSource:"auto_checker",status:"draft",revision:1,
          reviewSuggested:automatic.awarded===0,updatedAt:when};
        tx.create(gradeRef,{...values,createdAt:when});
        tx.create(gradeRef.collection("revisions").doc("1"),{...values,createdAt:when,action:"objective_draft_checked"});
        tx.create(db.collection(prefix+"grade_audit").doc(),{
          schoolId:ctx.schoolId,taskId,studentUid:ctx.uid,actorUid:ctx.uid,
          actorType:"system_on_submission",action:"objective_grade_checked",revision:1,createdAt:when});
      }
      // Delete the editable canonical-person draft only after this immutable
      // submission version has been written in the same transaction.
      const draftRef=db.doc(prefix+"assessment_response_drafts/"+hash(ctx.schoolId,taskId,personId));
      tx.delete(draftRef);
      tx.create(auditRef,{schoolId:ctx.schoolId,taskId,submissionId,studentUid:ctx.uid,
        action:version===1?"assessment_response_submitted":"assessment_response_resubmitted",
        source,version,submissionDigest:digest,createdAt:when});
      receipt={submissionId,version,status:"submitted",alreadyExisted:false};
    });
    if(!receipt.alreadyExisted)await writeSchoolNotification({
      db,schoolId:ctx.schoolId,uid:taskData.reviewerUid||taskData.ownerUid,
      id:"assessment_submission_"+taskId+"_"+ctx.uid+"_"+receipt.version,
      title:receipt.version>1?"Assessment response resubmitted":"Assessment response submitted",
      body:(taskData.title||"Assessment")+" · a student response is ready for review.",
      type:"submission",sourceId:taskId,target:"school-gradebook.html"
    }).catch(()=>{});
    return receipt;
  }

  if(!ctx.roles.includes("teacher"))deny("permission-denied","Teacher review access is required.");
  const grantRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
  async function teacherReadAuthority(){
    const [member,grant,currentTask]=await Promise.all([memberRef.get(),grantRef.get(),taskRef.get()]);
    if(!member.exists||member.data().status!=="active"||member.data().schoolId!==ctx.schoolId||
       !Array.isArray(member.data().roles)||!member.data().roles.includes("teacher")||
       !grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
       grant.data().offeringId!==offeringId||grant.data().status!=="active"||
       !currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||
       (currentTask.data().reviewerUid||currentTask.data().ownerUid)!==ctx.uid||
       currentTask.data().submissionSource!==source)
      deny("permission-denied","Only the currently responsible assigned teacher may review this response.");
  }
  async function teacherWriteAuthority(tx){
    await verifyMembership(tx,"teacher");
    const [grant,currentTask]=await Promise.all([tx.get(grantRef),tx.get(taskRef)]);
    if(!grant.exists||grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
       grant.data().offeringId!==offeringId||grant.data().status!=="active"||
       !currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||
       (currentTask.data().reviewerUid||currentTask.data().ownerUid)!==ctx.uid||
       currentTask.data().submissionSource!==source||currentTask.data().offeringId!==offeringId)
      deny("permission-denied","Teacher review scope changed.");
    return currentTask.data();
  }
  await teacherReadAuthority();

  if(input.action==="inbox"){
    const inboxLimit=objective?200:100;
    const snap=await collection.where("taskId","==",taskId).limit(inboxLimit+1).get();
    if(snap.size>inboxLimit)deny("resource-exhausted","Submission inbox requires pagination.");
    const rows=snap.docs.filter(doc=>doc.data().schoolId===ctx.schoolId&&doc.data().offeringId===offeringId);
    const people=await Promise.all(rows.map(doc=>db.doc(prefix+"people/"+doc.data().personId).get()));
    return {taskId,submissions:rows.map((doc,index)=>({
      submissionId:doc.id,studentUid:doc.data().studentUid,personId:doc.data().personId,
      studentName:people[index].exists&&people[index].data().schoolId===ctx.schoolId?
        people[index].data().displayName:"Student",
      status:doc.data().status,version:doc.data().currentVersion,
      submissionSource:source,updatedAt:doc.data().updatedAt?.toMillis?.()||null
    }))};
  }

  const targetId=checkId(input.submissionId,"Submission ID",128);
  const targetRef=collection.doc(targetId);
  if(input.action==="inspect"){
    const record=await targetRef.get();
    if(!record.exists||record.data().schoolId!==ctx.schoolId||record.data().taskId!==taskId||
       record.data().offeringId!==offeringId||record.data().submissionSource!==source)
      deny("not-found","Submission unavailable.");
    const data=record.data(),version=await targetRef.collection("versions").doc(String(data.currentVersion)).get();
    if(!version.exists||version.data().schoolId!==ctx.schoolId||
       version.data().submissionDigest!==data.submissionDigest||
       digestSubmission(source,version.data().payload)!==data.submissionDigest)
      deny("failed-precondition","The immutable submission version could not be verified.");
    if(multiple){
      const frozen=version.data();
      if(!Number.isSafeInteger(data.currentVersion)||data.currentVersion<1||frozen.version!==data.currentVersion||
         frozen.taskId!==taskId||frozen.offeringId!==offeringId||frozen.submissionSource!==source||
         frozen.personId!==data.personId||frozen.studentUid!==data.studentUid||
         digestSubmission(source,data.payload)!==data.submissionDigest)
        deny("data-loss","The immutable multiple-answer evidence requires reconciliation.");
    }
    return {submissionId:targetId,studentUid:data.studentUid,personId:data.personId,
      status:data.status,version:data.currentVersion,submissionSource:source,payload:multiple?version.data().payload:data.payload,
      submissionDigest:data.submissionDigest,reopenReason:data.revisionRequestMessage||"",
      revisionDueAt:data.revisionDueAt?.toMillis?.()||null};
  }

  if(input.action==="request_revision"){
    if(objective)deny("failed-precondition","Objective submissions do not support ordinary teacher reopening in this workflow.");
    const reason=String(input.reason||"").trim();
    if(reason.length>2000)deny("invalid-argument","Revision feedback is too long.");
    const extension=extensionTimestamp(input.extensionDueAt);
    if(Date.now()>taskData.dueAt.toMillis()&&!extension)
      deny("failed-precondition","The original deadline passed. Set an explicit revision extension.");
    const auditRef=db.collection(prefix+"submission_audit").doc();
    let revisionStudentUid=null,revisionNotificationUid=null;
    await db.runTransaction(async tx=>{
      const currentTask=await teacherWriteAuthority(tx);
      await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
      if(singleSubmission(currentTask))deny("failed-precondition","Quizzes and exams do not allow ordinary submission reopening.");
      const record=await tx.get(targetRef);
      if(!record.exists||record.data().schoolId!==ctx.schoolId||
         record.data().taskId!==taskId||record.data().offeringId!==offeringId||
         !["submitted","reviewed"].includes(record.data().status))
        deny("failed-precondition","Only a submitted response can be reopened.");
      revisionStudentUid=record.data().studentUid;
      const gradeRef=db.doc(prefix+"student_grades/"+hash(taskId,revisionStudentUid)),
        studentPersonRef=db.doc(prefix+"people/"+checkId(record.data().personId,"Student person",128)),
        [grade,studentPerson]=await Promise.all([tx.get(gradeRef),tx.get(studentPersonRef)]);
      if(studentPerson.exists&&studentPerson.data().schoolId===ctx.schoolId&&
         studentPerson.data().status==="active"&&studentPerson.data().kind==="student"&&
         typeof studentPerson.data().authUid==="string")
        revisionNotificationUid=studentPerson.data().authUid;
      if(grade.exists&&grade.data().status==="published")
        deny("failed-precondition","Published grades require a grade correction workflow, not submission reopening.");
      const when=FieldValue.serverTimestamp();
      tx.update(targetRef,{status:"reopened",revisionRequestMessage:reason,
        revisionDueAt:extension,updatedAt:when});
      tx.create(auditRef,{schoolId:ctx.schoolId,taskId,submissionId:targetId,
        actorUid:ctx.uid,studentUid:revisionStudentUid,action:"assessment_response_revision_requested",
        version:record.data().currentVersion,reason,createdAt:when});
    });
    if(revisionNotificationUid)await writeSchoolNotification({
      db,schoolId:ctx.schoolId,uid:revisionNotificationUid,
      id:"assessment_revision_"+taskId+"_"+targetId,
      title:"Assessment revision requested",
      body:(taskData.title||"Assessment")+" · your teacher requested a revised response.",
      type:"submission",sourceId:taskId,target:"student-assessments.html"
    }).catch(()=>{});
    return {submissionId:targetId,status:"reopened"};
  }

  deny("invalid-argument","Unknown general assessment submission operation.");
 };
}

module.exports={createSchoolAssessmentSubmissionService,multipleAnswerTransactionAllowed,digestSubmission,normalizePayload,normalizeDraftPayload};
