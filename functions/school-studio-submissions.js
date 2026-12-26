"use strict";
const {singleSubmission}=require("./assessment-submission-policy.js");
/**
 * Student Studio assessment handoff with immutable server-frozen versions.
 * Independent of live 3.0 Studio/Gradebook until the tenant cutover.
 */
const {createHash}=require("node:crypto");
const {FieldValue,Timestamp}=require("firebase-admin/firestore");
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const {assertOfferingGradeWritable}=require("./school-grade-write-fence.js");
const {rowKey,checkId}=require("./school-academics.js");
const {digestProject,digestSource}=require("./school-studio-projects.js");
const {writeSchoolNotification}=require("./school-notifications.js");
const {studentAccountUids,studentRecordUidAllowed}=require("./student-account-history.js");
function deny(code,message){throw new TenantAccessError(code,message)}
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
function createSchoolStudioSubmissionService({db}){
 return async request=>{
  const input=request.data||{},ctx=await getSchoolContext({db,request,schoolId:input.schoolId});
  const taskId=checkId(input.taskId,"Assessment task",128);
  const prefix="schools/"+ctx.schoolId+"/";
  const taskRef=db.doc(prefix+"assessments/"+taskId);
  const schoolRef=db.doc("platform_schools/"+ctx.schoolId);
  const membershipRef=db.doc(prefix+"memberships/"+ctx.uid);
  const submissions=db.collection(prefix+"studio_submissions");
  async function verifySchool(tx,role){
   if(ctx.platformOverride&&role==="teacher")return {roles:["teacher"],status:"active"};
   const [school,member]=await Promise.all([tx.get(schoolRef),tx.get(membershipRef)]);
   if(!school.exists||!["active","pilot"].includes(school.data().state)||!member.exists||
      member.data().status!=="active"||member.data().schoolId!==ctx.schoolId||
      !Array.isArray(member.data().roles)||!member.data().roles.includes(role))
    deny("permission-denied","School membership changed. Refresh access before continuing.");
   return member.data();
  }
  const task=await taskRef.get();
  if(!task.exists||task.data().schoolId!==ctx.schoolId||
     task.data().submissionSource!=="studio"||task.data().status!=="deployed")
   deny("not-found","This school's Studio assessment is unavailable.");
  const offeringId=task.data().offeringId;
  if(["submit","submit_closed_exam","my_status","my_snapshot","my_receipt"].includes(input.action)){
   if(!ctx.roles.includes("student"))deny("permission-denied","Student permission is required.");
   if(task.data().published!==true)
    deny("not-found","This Studio assessment is not published to students.");
   const membership=await membershipRef.get();
   const personId=membership.data()?.personId;
   if(typeof personId!=="string")deny("failed-precondition","Link your verified school person record before submitting.");
   checkId(personId,"Person ID",128);
   const personRef=db.doc(prefix+"people/"+personId);
   const enrollmentRef=db.doc(prefix+"enrollments/"+rowKey(personId,offeringId));
   const currentSubmissionId=hash(ctx.schoolId,taskId,ctx.uid),
     currentSubmissionRef=submissions.doc(currentSubmissionId);
   async function resolveStudentSubmission(personData,read=ref=>ref.get()){
    const candidates=studentAccountUids(personData,ctx.uid).map(uid=>{
      const submissionId=hash(ctx.schoolId,taskId,uid);
      return {uid,submissionId,ref:submissions.doc(submissionId)};
    }),docs=await Promise.all(candidates.map(row=>read(row.ref))),
      existing=candidates.map((row,index)=>({...row,doc:docs[index]})).filter(row=>row.doc.exists);
    for(const row of existing){
      const data=row.doc.data();
      if(data.schoolId!==ctx.schoolId||data.taskId!==taskId||data.offeringId!==offeringId||
         data.personId!==personId||!studentRecordUidAllowed(personData,ctx.uid,data.studentUid))
       deny("data-loss","A Studio submission in this recovered account history does not match the canonical student.");
    }
    if(existing.length>1)
     deny("failed-precondition","Multiple Studio submissions exist for this assessment across recovered accounts. Ask an administrator to reconcile them.");
    return existing[0]||{uid:ctx.uid,submissionId:currentSubmissionId,ref:currentSubmissionRef,doc:docs[0]};
   }
   async function resolveStudentProject(personData,projectId,read=ref=>ref.get()){
    const candidates=studentAccountUids(personData,ctx.uid).map(uid=>({
      uid,ref:db.doc(prefix+"student_code_projects/"+uid+"/projects/"+projectId)
    })),docs=await Promise.all(candidates.map(row=>read(row.ref))),
      existing=candidates.map((row,index)=>({...row,doc:docs[index]})).filter(row=>row.doc.exists);
    for(const row of existing){
      const data=row.doc.data();
      if(data.schoolId!==ctx.schoolId||data.ownerUid!==row.uid||
         !studentRecordUidAllowed(personData,ctx.uid,data.ownerUid))
       deny("data-loss","A Studio project in this recovered account history does not match the canonical student.");
    }
    if(existing.length>1)
     deny("data-loss","Multiple Studio projects share this project ID across recovered accounts.");
    return existing[0]||null;
   }
   // Read every verified account's canonical grade record, including a zero or draft.
   // In the submit transaction this read conflicts with a concurrent grade save.
   async function hasSavedGrade(personData,read=ref=>ref.get()){
    const uids=studentAccountUids(personData,ctx.uid);
    const grades=await Promise.all(uids.map(uid=>read(db.doc(prefix+"student_grades/"+hash(taskId,uid)))));
    return grades.some(grade=>grade.exists);
   }
   function ungradedResubmissionAllowed(assessment,submission,hasGrade){
    return submission?.status==="submitted"&&!hasGrade&&
      assessment.manualOpenRequired!==true&&!singleSubmission(assessment);
   }
   // The only permitted closed-session handoff source is an immutable final receipt.
   function closedExamEpoch(data){
    const epoch=Number(data.manualSessionEpoch||0);
    return data.manualOpenRequired===true&&data.manualAccessState==="closed"&&
      Number.isSafeInteger(epoch)&&epoch>0&&Number(data.manualClosedSessionEpoch)===epoch?epoch:0;
   }
   async function closingCheckpoint(data,personData,read=ref=>ref.get()){
    const epoch=closedExamEpoch(data);
    if(!epoch)return null;
    const uids=studentAccountUids(personData,ctx.uid);
    const docs=await Promise.all(uids.map(uid=>read(db.doc(prefix+"studio_exam_close_receipts/"+taskId+
      "/sessions/"+epoch+"/studio_exam_final_checkpoints/"+uid))));
    const found=docs.map((snap,index)=>({snap,uid:uids[index]})).filter(item=>item.snap.exists);
    if(found.length!==1)return null;
    const {snap,uid}=found[0],row=snap.data(),binding=row?.artifacts?.assessment;
    if(!row||row.schoolId!==ctx.schoolId||row.taskId!==taskId||row.personId!==personId||
       row.studentUid!==uid||!studentRecordUidAllowed(personData,ctx.uid,row.studentUid)||row.closingEpoch!==epoch||
       !Number.isSafeInteger(row.projectRevision)||row.projectRevision<1||
       typeof row.projectId!=="string"||binding?.provisionedBy!=="assessment-launch"||
       binding.assessmentOrigin==="legacy"||(binding.taskId||binding.assessmentId)!==taskId||
       binding.offeringId!==offeringId||Number(binding.sessionEpoch)!==epoch||
       !(row.savedAt?.toMillis?.()>0)||!Array.isArray(row.files)||!row.files.some(file=>typeof file.content==="string"&&file.content.trim())||
       row.contentDigest!==digestProject(row.files,row.artifacts||{})||
       row.sourceDigest!==digestSource(row.files,row.language))return null;
    return row;
   }
   async function closedVariant(assessment,personData,checkpoint,attempt,submissionId,read=ref=>ref.get()){
    const ids=[...new Set([submissionId,...studentAccountUids(personData,ctx.uid).map(uid=>hash(ctx.schoolId,taskId,uid))])];
    const refs=ids.map(id=>db.doc(prefix+"studio_variant_assignments/"+id+"/attempts/"+attempt));
    const docs=await Promise.all(refs.map(ref=>read(ref)));
    const found=docs.filter(doc=>doc.exists);
    if(!found.length)return null;
    const row=found[0].data();
    const valid=data=>data.schoolId===ctx.schoolId&&data.taskId===taskId&&data.offeringId===offeringId&&
      data.personId===personId&&studentRecordUidAllowed(personData,ctx.uid,data.studentUid)&&data.attempt===attempt&&
      /^[a-f0-9]{24}$/.test(data.variantId)&&data.poolFingerprint===assessment.personalizedTask.poolFingerprint&&
      Array.isArray(assessment.personalizedTask.variantIds)&&assessment.personalizedTask.variantIds.includes(data.variantId)&&
      typeof data.prompt==="string"&&data.prompt.trim().length>=20&&data.createdAt?.toMillis?.()>0&&
      data.createdAt.toMillis()<=checkpoint.savedAt.toMillis();
    if(!found.every(doc=>{const data=doc.data();return valid(data)&&data.variantId===row.variantId&&
      data.prompt===row.prompt&&(data.evaluationNotes||"")===(row.evaluationNotes||"")&&
      data.createdAt.toMillis()===row.createdAt.toMillis();}))return null;
    return {data:row,alias:docs[0].exists?null:{ref:refs[0],data:{...row}}};
   }
   if(input.action==="my_status"){
    const [person,enrollment]=await Promise.all([personRef.get(),enrollmentRef.get()]);
    if(!person.exists||person.data().schoolId!==ctx.schoolId||
      person.data().authUid!==ctx.uid||person.data().kind!=="student"||
      !enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||
      enrollment.data().personId!==personId||enrollment.data().offeringId!==offeringId)
     deny("permission-denied","You do not have a verified enrollment in this course.");
    const located=await resolveStudentSubmission(person.data()),submission=located.doc;
    const exam=task.data(),epoch=closedExamEpoch(exam),head=submission.exists?submission.data():null;
    const savedGrade=(submission.exists||epoch)?await hasSavedGrade(person.data()):false;
    const canResubmit=submission.exists&&ungradedResubmissionAllowed(exam,head,savedGrade);
    const checkpoint=epoch&&person.data().status==="active"&&enrollment.data().status==="active"?
      await closingCheckpoint(exam,person.data()):null;
    const revisionOpen=head?.status==="reopened";
    const deadline=revisionOpen?(head.revisionDueAt?.toMillis?.()||0):0;
    const attempt=revisionOpen?Number(head.currentVersion)+1:1;
    const variantReady=!checkpoint||exam.personalizedTask?.enabled!==true||Boolean(await closedVariant(exam,person.data(),checkpoint,attempt,located.submissionId));
    const canSubmitClosedExam=Boolean(checkpoint&&variantReady&&attempt<=30&&(exam.lifecycle||"active")==="active"&&
      (!head&&!savedGrade||revisionOpen&&checkpoint.savedAt?.toMillis?.()>=(head.updatedAt?.toMillis?.()||Infinity))&&
      (exam.allowLateSubmissions===true||Date.now()<=Math.max(exam.dueAt.toMillis(),deadline)));
    return {taskId,submitted:submission.exists,canResubmit,canSubmitClosedExam,
      closedExamCheckpoint:checkpoint?{sessionEpoch:epoch,projectRevision:checkpoint.projectRevision,
        savedAt:checkpoint.savedAt?.toMillis?.()||null}:null,
      status:submission.exists?submission.data().status:"not_submitted",
      version:submission.exists?submission.data().currentVersion:0,
      variantId:submission.exists?submission.data().variantId||"":"" ,
      revisionRequested:submission.exists&&submission.data().status==="reopened",
      requestMessage:submission.exists&&submission.data().status==="reopened"?
       submission.data().revisionRequestMessage||"":"",
      revisionDueAt:submission.exists&&submission.data().status==="reopened"?
       submission.data().revisionDueAt?.toMillis?.()||null:null};
   }
   if(input.action==="my_snapshot"||input.action==="my_receipt"){
    // A student may retrieve only their own latest immutable submission after
    // verifying current school membership and enrollment. This is a recovery
    // source, never a substitute for or mutation of the working project.
    const [school,member,person,enrollment]=await Promise.all([
      schoolRef.get(),membershipRef.get(),personRef.get(),enrollmentRef.get()
    ]);
    if(!school.exists||!["active","pilot"].includes(school.data().state)||
       !member.exists||member.data().status!=="active"||
       member.data().schoolId!==ctx.schoolId||
       !Array.isArray(member.data().roles)||!member.data().roles.includes("student")||
       member.data().personId!==personId||
       !person.exists||person.data().schoolId!==ctx.schoolId||
       person.data().authUid!==ctx.uid||person.data().kind!=="student"||
       person.data().status!=="active"||
       !enrollment.exists||enrollment.data().schoolId!==ctx.schoolId||
       enrollment.data().personId!==personId||enrollment.data().offeringId!==offeringId||
       enrollment.data().status!=="active")
      deny("permission-denied","Student school membership or enrollment could not be verified for recovery.");
    const located=await resolveStudentSubmission(person.data()),submission=located.doc,
      submissionRef=located.ref;
    if(input.action==="my_receipt"){
     // Confirm only an exact immutable version. This is metadata, not exam
     // source access, and cannot create or reopen any submission.
     const projectId=checkId(input.projectId,"Studio project",128),
       projectRevision=input.projectRevision,version=input.version;
     if(!Number.isSafeInteger(projectRevision)||projectRevision<1||
        !Number.isSafeInteger(version)||version<1||version>30)
      deny("invalid-argument","Provide the exact attempted project revision and submission version.");
     if(!submission.exists||submission.data().currentVersion<version)return {taskId,found:false};
     const frozen=await submissionRef.collection("versions").doc(String(version)).get();
     const data=frozen.exists?frozen.data():null;
     if(!data||data.schoolId!==ctx.schoolId||data.personId!==personId||
        data.taskId!==taskId||data.offeringId!==offeringId||
        !studentRecordUidAllowed(person.data(),ctx.uid,data.studentUid)||data.version!==version)
      deny("failed-precondition","The submission receipt could not be verified.");
     if(data.projectId!==projectId||data.projectRevision!==projectRevision)return {taskId,found:false};
     return {taskId,found:true,version,projectId,projectRevision,
       submittedAt:data.submittedAt?.toMillis?.()||null};
    }
    if(task.data().manualOpenRequired===true&&
       (task.data().manualAccessState!=="open"||
        (task.data().lifecycle||"active")!=="active"))
      deny("failed-precondition","Your teacher must open this section's exam before you can restore submitted project source.");
    if(!submission.exists)return {taskId,found:false};
    const current=submission.data(),version=Number(current.currentVersion);
    if(current.schoolId!==ctx.schoolId||
       !studentRecordUidAllowed(person.data(),ctx.uid,current.studentUid)||
       current.personId!==personId||current.offeringId!==offeringId||
       current.taskId!==taskId||!Number.isInteger(version)||version<1)
      deny("failed-precondition","The submitted project recovery reference is invalid.");
    const frozen=await submissionRef.collection("versions").doc(String(version)).get();
    const data=frozen.exists?frozen.data():null;
    if(!data||data.schoolId!==ctx.schoolId||
       !studentRecordUidAllowed(person.data(),ctx.uid,data.studentUid)||
       data.personId!==personId||data.taskId!==taskId||data.offeringId!==offeringId||
       data.version!==version||data.projectId!==current.projectId||
       !Array.isArray(data.files)||!data.files.length||
       data.contentDigest!==digestProject(data.files,data.artifacts||{})||
       current.contentDigest!==data.contentDigest)
      deny("failed-precondition","The submitted project recovery snapshot could not be verified.");
    // Do not expose private teacher evaluation notes or another learner's
    // scenario. Return only the student's submitted source and artifacts.
    return {taskId,found:true,version,projectId:data.projectId,
      language:data.sourceLanguage,files:data.files,artifacts:data.artifacts||{},
      contentDigest:data.contentDigest,submittedAt:data.submittedAt?.toMillis?.()||null};
   }
   const closedHandoff=input.action==="submit_closed_exam";
   const requestedEpoch=Number(input.sessionEpoch);
   if(closedHandoff&&(!Number.isSafeInteger(requestedEpoch)||requestedEpoch<1))
    deny("invalid-argument","Choose the confirmed closed examination session.");
   let projectId=closedHandoff?null:checkId(input.projectId,"Studio project",128);
   let revision=closedHandoff?null:input.projectRevision;
   if(!closedHandoff&&(!Number.isInteger(revision)||revision<1))
    deny("invalid-argument","Save the current project revision before submitting.");
   const expectedVersion=input.expectedVersion;
   if(expectedVersion!==undefined&&(!Number.isInteger(expectedVersion)||expectedVersion<0||expectedVersion>30))
    deny("invalid-argument","Provide the last inspected submission version.");
   const auditRef=db.collection(prefix+"submission_audit").doc();
   let receipt;
   await db.runTransaction(async tx=>{
    const [activeMember,person,enrollment,currentTask]=await Promise.all([
     verifySchool(tx,"student"),tx.get(personRef),tx.get(enrollmentRef),tx.get(taskRef)
    ]);
    const locatedSubmission=person.exists?
      await resolveStudentSubmission(person.data(),ref=>tx.get(ref)):
      {submissionId:currentSubmissionId,ref:currentSubmissionRef,doc:await tx.get(currentSubmissionRef)},
      submissionId=locatedSubmission.submissionId,submissionRef=locatedSubmission.ref,
      submission=locatedSubmission.doc,
      locatedProject=person.exists&&!closedHandoff?
        await resolveStudentProject(person.data(),projectId,ref=>tx.get(ref)):null;
    let project=locatedProject?.doc;
    if(activeMember.personId!==personId||!person.exists||person.data().authUid!==ctx.uid||
       person.data().schoolId!==ctx.schoolId||person.data().status!=="active"||
       person.data().kind!=="student"||!enrollment.exists||
       enrollment.data().schoolId!==ctx.schoolId||enrollment.data().personId!==personId||
       enrollment.data().offeringId!==offeringId||enrollment.data().status!=="active")
     deny("permission-denied","Student enrollment or identity changed.");
    const assessment=currentTask.data();
    if(!currentTask.exists||assessment.schoolId!==ctx.schoolId||
       assessment.submissionSource!=="studio"||assessment.status!=="deployed"||
       assessment.published!==true||assessment.offeringId!==offeringId)
     deny("failed-precondition","The assigned Studio assessment is no longer available.");
    const lifecycle=assessment.lifecycle||"active",
      revisionOpen=submission.exists&&submission.data().status==="reopened";
    if(["archived","cancelled"].includes(lifecycle))
     deny("failed-precondition","This assessment is no longer accepting student submissions.");
    if(closedHandoff){
     if(closedExamEpoch(assessment)!==requestedEpoch||lifecycle!=="active")
      deny("failed-precondition","The closed examination session changed. Refresh My Assessments.");
     const checkpoint=await closingCheckpoint(assessment,person.data(),ref=>tx.get(ref));
     if(!checkpoint)deny("failed-precondition","No verified final cloud checkpoint exists for this session. Contact your teacher.");
     if(revisionOpen&&!(checkpoint.savedAt?.toMillis?.()>=(submission.data().updatedAt?.toMillis?.()||Infinity)))
      deny("failed-precondition","This checkpoint predates the teacher's revision request. A new exam session is required.");
     projectId=checkId(checkpoint.projectId,"Studio project",128);
     revision=checkpoint.projectRevision;
     project={exists:true,data:()=>({...checkpoint,ownerUid:checkpoint.studentUid,
       revision:checkpoint.projectRevision,status:"active"})};
     if(!submission.exists&&await hasSavedGrade(person.data(),ref=>tx.get(ref)))
      deny("failed-precondition","A grade already exists. Ask your teacher to review the saved checkpoint.");
    }else if(assessment.manualOpenRequired===true&&assessment.manualAccessState!=="open")
     deny("failed-precondition","Your teacher has not opened this Studio exam session, or has already closed it.");
   if(lifecycle==="closed"&&!revisionOpen)
     deny("failed-precondition","This assessment is closed to new submissions.");
    const now=Date.now();
    const revisionDeadline=revisionOpen?
      submission.data().revisionDueAt?.toMillis?.()||0:0;
    if((assessment.manualOpenRequired!==true&&now<assessment.opensAt.toMillis())||
       (assessment.allowLateSubmissions!==true&&now>assessment.dueAt.toMillis()&&now>revisionDeadline))
     deny("failed-precondition","The Studio submission deadline has passed. Ask your teacher for an explicit revision extension.");
    if(!project?.exists||project.data().schoolId!==ctx.schoolId||
       !studentRecordUidAllowed(person.data(),ctx.uid,project.data().ownerUid))
     deny("permission-denied","Choose a saved Studio project owned by your canonical student identity.");
    if(project.data().status==="archived")
     deny("failed-precondition","Restore the archived project before submitting.");
    const binding=project.data().artifacts?.assessment;
    if(binding?.provisionedBy==="assessment-launch"&&
       ((binding.taskId||binding.assessmentId)!==taskId||binding.offeringId!==offeringId||
        binding.assessmentOrigin==="legacy"))
     deny("permission-denied","This saved project belongs to a different assessment or class.");
    if(assessment.manualOpenRequired===true){
     if(binding?.provisionedBy!=="assessment-launch"||
        (binding.taskId||binding.assessmentId)!==taskId||
        binding.offeringId!==offeringId||
        Number(binding.sessionEpoch||0)!==Number(assessment.manualSessionEpoch||0))
      deny("failed-precondition","Submit the project opened from this examination's current class session.");
    }
    if(project.data().revision!==revision)
     deny("failed-precondition","Project changed. Save the latest revision before submitting.");
    const files=project.data().files;
    if(!Array.isArray(files)||!files.length||!files.some(file=>typeof file.content==="string"&&file.content.trim()))
     deny("failed-precondition","The saved project has no source content to submit. Open your working files and save again.");
    if(project.data().contentDigest!==digestProject(files,project.data().artifacts||{}))
     deny("failed-precondition","The saved project checksum could not be verified.");
    let version=1;
    if(submission.exists){
     const prior=submission.data();
     if(prior.schoolId!==ctx.schoolId||prior.personId!==personId||
        !studentRecordUidAllowed(person.data(),ctx.uid,prior.studentUid)||
        prior.taskId!==taskId||prior.offeringId!==offeringId)
      deny("permission-denied","The stored submission belongs to a different student identity.");
     if(prior.status==="submitted"&&prior.projectId===projectId&&
       prior.projectRevision===revision&&(!closedHandoff||prior.contentDigest===project.data().contentDigest)){
      receipt={submissionId,version:prior.currentVersion,status:"submitted",alreadyExisted:true};return;
     }
     if(expectedVersion!==undefined&&prior.currentVersion!==expectedVersion)
      deny("failed-precondition","Another submission version was recorded. Check status before submitting again.");
     if(singleSubmission(assessment))deny("failed-precondition","Quizzes and exams accept only one final submission.");
     if(prior.status!=="reopened"&&!ungradedResubmissionAllowed(assessment,prior,
       await hasSavedGrade(person.data(),ref=>tx.get(ref))))
      deny("failed-precondition","This submission is locked. Your teacher must reopen it before a new submission.");
     version=prior.currentVersion+1;
     if(version>30)deny("failed-precondition","The Studio revision limit was reached. Ask your teacher for assistance.");
    }
    if(!submission.exists&&expectedVersion!==undefined&&expectedVersion!==0)
     deny("failed-precondition","The submission history changed. Check status before submitting again.");
    let variantId="",variantPrompt="",variantEvaluationNotes="",variantAlias=null;
    if(assessment.personalizedTask?.enabled===true){
      variantId=String(input.variantId||"");
      const variantAttempt=Number(input.variantAttempt),prior=submission.exists?submission.data():null;
      const reuse=Boolean(prior?.status==="submitted"&&assessment.manualOpenRequired!==true);
      const assignedAttempt=reuse?prior.currentVersion:version;
      // A browser may still hold the same previously issued variant after an ungraded resubmission.
      // The current authoritative assignment and head must agree; a teacher reopen requires the new attempt.
      if(!closedHandoff&&(!/^[a-f0-9]{24}$/.test(variantId)||!Number.isSafeInteger(variantAttempt)||variantAttempt<1||
         (reuse?(variantAttempt>assignedAttempt||prior.variantId!==variantId):variantAttempt!==version)))
        deny("failed-precondition","Open this personalized task from My Assignments before submitting.");
      const assignmentRef=db.doc(prefix+"studio_variant_assignments/"+submissionId+"/attempts/"+assignedAttempt);
      const recovered=closedHandoff?await closedVariant(assessment,person.data(),project.data(),assignedAttempt,submissionId,ref=>tx.get(ref)):null;
      const assigned=closedHandoff?{exists:Boolean(recovered),data:()=>recovered?.data}:await tx.get(assignmentRef);
      const data=assigned.exists?assigned.data():null;
      if(closedHandoff){
       if(!recovered)deny("failed-precondition","No matching personalized task was assigned before this checkpoint.");
       variantId=String(data.variantId||"");
       variantAlias=recovered.alias;
      }
      if(!assigned.exists||!/^[a-f0-9]{24}$/.test(variantId)||data.schoolId!==ctx.schoolId||data.taskId!==taskId||
         !studentRecordUidAllowed(person.data(),ctx.uid,data.studentUid)||
         data.personId!==personId||data.attempt!==assignedAttempt||
         data.variantId!==variantId||
         data.poolFingerprint!==assessment.personalizedTask.poolFingerprint||
         !Array.isArray(assessment.personalizedTask.variantIds)||
         !assessment.personalizedTask.variantIds.includes(variantId)||
         typeof data.prompt!=="string"||data.prompt.trim().length<20)
        deny("failed-precondition","The personalized task does not match this submission attempt.");
      variantPrompt=data.prompt;
      variantEvaluationNotes=typeof data.evaluationNotes==="string"?data.evaluationNotes:"";
      if(reuse){
        const nextRef=db.doc(prefix+"studio_variant_assignments/"+submissionId+"/attempts/"+version);
        const next=await tx.get(nextRef);
        if(next.exists)deny("failed-precondition","The next personalized revision already has a task. Reload before submitting.");
        variantAlias={ref:nextRef,data:{...data,attempt:version,studentUid:ctx.uid}};
      }
    }
    // Existing submission receipts return before the write fence.
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    const versionRef=submissionRef.collection("versions").doc(String(version));
    const artifacts=project.data().artifacts||{},frozenDigest=digestProject(files,artifacts),
      sourceDigest=digestSource(files,project.data().language),when=FieldValue.serverTimestamp();
    if(variantAlias)tx.create(variantAlias.ref,variantAlias.data);
    tx.create(versionRef,{schoolId:ctx.schoolId,taskId,offeringId,studentUid:ctx.uid,personId,
      projectId,projectRevision:revision,files,artifacts,contentDigest:frozenDigest,sourceDigest,
      sourceLanguage:project.data().language,variantId,variantPrompt,variantEvaluationNotes,submittedAt:when,version,
      ...(closedHandoff?{submissionBasis:"exam_final_checkpoint",examSessionEpoch:requestedEpoch,
        examCheckpointSavedAt:project.data().savedAt}: {})});
    if(submission.exists){
     const prior=submission.data(),previousStudentUids=[...new Set([
       ...(Array.isArray(prior.previousStudentUids)?prior.previousStudentUids:[]),
       ...(prior.studentUid&&prior.studentUid!==ctx.uid?[prior.studentUid]:[])
     ])].slice(-20);
     tx.update(submissionRef,{status:"submitted",currentVersion:version,
       studentUid:ctx.uid,personId,previousStudentUids,
       projectId,projectRevision:revision,variantId,contentDigest:frozenDigest,
       revisionRequestMessage:null,revisionDueAt:null,updatedAt:when});
    }else{
     tx.create(submissionRef,{schoolId:ctx.schoolId,taskId,offeringId,studentUid:ctx.uid,
       personId,projectId,projectRevision:revision,variantId,contentDigest:frozenDigest,
       status:"submitted",currentVersion:version,createdAt:when,updatedAt:when});
    }
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,submissionId,studentUid:ctx.uid,
      action:version===1?"studio_submitted":"studio_resubmitted",version,createdAt:when,
      ...(closedHandoff?{submissionBasis:"exam_final_checkpoint",examSessionEpoch:requestedEpoch}: {})});
    receipt={submissionId,version,status:"submitted",alreadyExisted:false};
   });
   if(!receipt.alreadyExisted){
    await writeSchoolNotification({
      db,schoolId:ctx.schoolId,uid:task.data().reviewerUid||task.data().ownerUid,
      id:"studio_submission_"+taskId+"_"+ctx.uid+"_"+receipt.version,
      title:receipt.version>1?"Studio project resubmitted":"Studio project submitted",
      body:(task.data().title||"Assessment")+" · a student submission is ready for review.",
      type:"submission",sourceId:taskId,target:"school-gradebook.html"
    }).catch(()=>{});
   }
   return receipt;
  }
  if(!ctx.roles.includes("teacher"))
   deny("permission-denied","Teacher review access is required.");
  const assignmentRef=db.doc(prefix+"staff_assignments/"+rowKey(ctx.uid,offeringId));
  const isAuthorized=async tx=>{
   await verifySchool(tx,"teacher");
   const [currentTask,grant]=await Promise.all([tx.get(taskRef),tx.get(assignmentRef)]);
   if(!currentTask.exists||currentTask.data().schoolId!==ctx.schoolId||
      currentTask.data().offeringId!==offeringId||currentTask.data().submissionSource!=="studio"||
      (!ctx.platformOverride&&((currentTask.data().reviewerUid||currentTask.data().ownerUid)!==ctx.uid||
       !grant.exists||grant.data().teacherUid!==ctx.uid||grant.data().offeringId!==offeringId||
       grant.data().schoolId!==ctx.schoolId||grant.data().status!=="active")))
    deny("permission-denied","Only the currently responsible assigned teacher may review this class task.");
   return currentTask.data();
  };
  // Verify course rights for reads as well, not only in mutation transactions.
  const [grant,member]=await Promise.all([assignmentRef.get(),membershipRef.get()]);
  if(!ctx.platformOverride&&((task.data().reviewerUid||task.data().ownerUid)!==ctx.uid||!grant.exists||
    grant.data().schoolId!==ctx.schoolId||grant.data().teacherUid!==ctx.uid||
    grant.data().offeringId!==offeringId||grant.data().status!=="active"||
    !member.exists||member.data().status!=="active"))
   deny("permission-denied","This task's review is not assigned to you.");
  if(input.action==="inbox"){
   const snap=await submissions.where("taskId","==",taskId).limit(101).get();
   if(snap.size===101)deny("resource-exhausted","Submission inbox requires pagination.");
   const rows=snap.docs.filter(d=>d.data().schoolId===ctx.schoolId&&d.data().offeringId===offeringId);
   const people=await Promise.all(rows.map(d=>db.doc(prefix+"people/"+d.data().personId).get()));
   return {taskId,submissions:rows.map((d,index)=>({
      submissionId:d.id,studentUid:d.data().studentUid,personId:d.data().personId,
      studentName:people[index].exists&&people[index].data().schoolId===ctx.schoolId?
        people[index].data().displayName:"Student",
      status:d.data().status,version:d.data().currentVersion,variantId:d.data().variantId||"",
      updatedAt:d.data().updatedAt?.toMillis?.()||null
    }))};
  }
  const submissionId=checkId(input.submissionId,"Submission ID",128);
  const submissionRef=submissions.doc(submissionId);
  if(input.action==="inspect"){
   const submission=await submissionRef.get();
   if(!submission.exists||submission.data().schoolId!==ctx.schoolId||
      submission.data().offeringId!==offeringId||submission.data().taskId!==taskId)
    deny("not-found","Submission unavailable.");
   const version=submission.data().currentVersion;
   const snapshot=await submissionRef.collection("versions").doc(String(version)).get();
   if(!snapshot.exists||snapshot.data().schoolId!==ctx.schoolId||
     snapshot.data().contentDigest!==digestProject(snapshot.data().files,snapshot.data().artifacts||{}))
    deny("failed-precondition","Frozen submission content is not verifiable.");
   let personalizedTask=null;
   const variantId=String(snapshot.data().variantId||"");
   if(variantId){
     const frozenPrompt=String(snapshot.data().variantPrompt||""),
       frozenNotes=String(snapshot.data().variantEvaluationNotes||"");
     if(frozenPrompt.trim().length>=20){
       personalizedTask={variantId,prompt:frozenPrompt,evaluationNotes:frozenNotes,source:"frozen_submission"};
     }else{
       const fingerprint=String(task.data().personalizedTask?.poolFingerprint||""),
         variant=await db.doc(prefix+"assessment_blueprint_private/"+task.data().blueprintId+
           "/pools/"+fingerprint+"/variants/"+variantId).get();
       if(!variant.exists||variant.data().schoolId!==ctx.schoolId||
          variant.data().blueprintId!==task.data().blueprintId||
          variant.data().fingerprint!==fingerprint||variant.data().variantId!==variantId||
          typeof variant.data().prompt!=="string"||variant.data().prompt.trim().length<20)
         deny("failed-precondition","The exact personalized task for this submitted version is unavailable.");
       personalizedTask={variantId,prompt:variant.data().prompt,
         evaluationNotes:variant.data().evaluationNotes||"",source:"verified_private_pool_fallback"};
     }
   }
   return {submissionId,taskId,status:submission.data().status,version,
     files:snapshot.data().files,artifacts:snapshot.data().artifacts||{},contentDigest:snapshot.data().contentDigest,
     sourceDigest:snapshot.data().sourceDigest||digestSource(snapshot.data().files,snapshot.data().sourceLanguage),
     language:snapshot.data().sourceLanguage,personalizedTask,
     automaticVerification:snapshot.data().verification||null};
  }
  if(input.action==="request_revision"){
   const expectedVersion=input.expectedVersion;
   if(expectedVersion!==undefined&&(!Number.isInteger(expectedVersion)||expectedVersion<1||expectedVersion>30))
    deny("invalid-argument","Provide the version currently being reviewed.");
   const reason=String(input.reason||"").trim();
   if(reason.length>2000)deny("invalid-argument","Revision feedback is too long.");
   let extensionDueAt=null;
   if(input.extensionDueAt!==undefined&&input.extensionDueAt!==null&&input.extensionDueAt!==""){
    const raw=input.extensionDueAt;
    if(typeof raw!=="string"||!/(Z|[+-]\d\d:\d\d)$/.test(raw))
      deny("invalid-argument","Revision extension must include an explicit timezone.");
    const until=Date.parse(raw);
    if(!Number.isFinite(until)||until<=Date.now()||until>Date.now()+30*86400000)
      deny("invalid-argument","Choose a future revision deadline no more than 30 days from now.");
    extensionDueAt=Timestamp.fromMillis(until);
   }
   if(Date.now()>task.data().dueAt.toMillis()&&!extensionDueAt)
    deny("failed-precondition","The original deadline passed. Set an explicit revision extension before reopening.");
   const auditRef=db.collection(prefix+"submission_audit").doc();
   let revisionStudentUid=null,revisionNotificationUid=null;
   await db.runTransaction(async tx=>{
    const currentTask=await isAuthorized(tx),lifecycle=currentTask.lifecycle||"active";
    await assertOfferingGradeWritable({db,tx,schoolId:ctx.schoolId,offeringId});
    if(singleSubmission(currentTask))deny("failed-precondition","Quizzes and exams do not allow ordinary submission reopening.");
    if(["archived","cancelled"].includes(lifecycle))
     deny("failed-precondition","Archived or cancelled assessments cannot request new student revisions.");
    const submission=await tx.get(submissionRef);
    if(!submission.exists||submission.data().schoolId!==ctx.schoolId||
       submission.data().taskId!==taskId||submission.data().offeringId!==offeringId||
       !["submitted","reviewed"].includes(submission.data().status))
     deny("failed-precondition","Only a submitted, unpublished revision can be reopened.");
    if(expectedVersion!==undefined&&submission.data().currentVersion!==expectedVersion)
     deny("failed-precondition","The student submitted a newer version. Refresh the review before requesting a revision.");
    if(Date.now()>currentTask.dueAt.toMillis()&&!extensionDueAt)
     deny("failed-precondition","The original deadline passed. Set an explicit revision extension before reopening.");
    // Grade publication is a separate guarded service; if a published grade
    // exists, this operation must fail closed and require formal correction.
    revisionStudentUid=submission.data().studentUid;
    const studentPersonRef=db.doc(prefix+"people/"+checkId(submission.data().personId,"Student person",128)),
      studentPerson=await tx.get(studentPersonRef);
    const person=studentPerson.exists?studentPerson.data():null;
    if(!person||person.schoolId!==ctx.schoolId||person.kind!=="student"||
       typeof person.authUid!=="string"||
       !studentRecordUidAllowed(person,person.authUid,revisionStudentUid))
     deny("failed-precondition","The canonical student identity could not be verified. Refresh the review.");
    if(person.status==="active")revisionNotificationUid=person.authUid;
    const gradeUids=studentAccountUids(person,person.authUid),
      grades=await Promise.all(gradeUids.map(uid=>tx.get(db.doc(prefix+"student_grades/"+hash(taskId,uid)))));
    if(grades.some(grade=>grade.exists&&grade.data().status==="published"))
     deny("failed-precondition","Published grades cannot be reopened without the correction workflow.");
    const now=FieldValue.serverTimestamp();
    tx.update(submissionRef,{status:"reopened",revisionRequestMessage:reason,
      revisionDueAt:extensionDueAt,revisionRequestedByUid:ctx.uid,updatedAt:now});
    tx.create(auditRef,{schoolId:ctx.schoolId,taskId,submissionId,
      actorUid:ctx.uid,action:"studio_revision_requested",createdAt:now});
   });
   if(revisionNotificationUid)await writeSchoolNotification({
     db,schoolId:ctx.schoolId,uid:revisionNotificationUid,
     id:"studio_revision_"+taskId+"_"+submissionId,
     title:"Studio revision requested",
     body:(task.data().title||"Assessment")+" · your teacher requested changes before grading.",
     type:"submission",sourceId:taskId,target:"student-assessments.html"
   }).catch(()=>{});
   return {submissionId,status:"reopened"};
  }
  deny("invalid-argument","Unknown Studio submission operation.");
 };
}
module.exports={createSchoolStudioSubmissionService};
