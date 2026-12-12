/** Assigns server-owned personalized Adminerva Studio variants from a teacher-approved private pool. */
const {randomBytes,createHash}=require("node:crypto");
const {legacyStudentRecordsForAccount}=require("./legacy-student-identity.js");
const {legacyStudentAccountAllowed}=require("./student-test-scope.js");

const PERSONALIZATION_MODE="ai_blueprint_pool_v1";
const MAX_POOL_SIZE=600;
const deny=(code,message)=>{const error=Error(message);error.code=code;throw error;};
const cleanId=(value,label)=>{
  const text=String(value??"").trim();
  // Match Firestore's document-ID size limit instead of imposing a narrower
  // application-only ceiling. Use actual control-character escapes so ordinary alphanumeric IDs
  // are not rejected.
  const byteLength=Buffer.byteLength(text,"utf8");
  if(!text||byteLength>1500||text==="."||text===".."||text.includes("/")||/[\u0000-\u001F\u007F]/.test(text))
    deny("invalid-argument",label+" is invalid.");
  return text;
};
const activeStudent=data=>data&&data.active!==false&&!["disabled","archived","suspended"].includes(String(data.status||"active"));
const millis=value=>value?.toMillis?.()||0;
const chooseIndex=max=>max>1?randomBytes(4).readUInt32BE(0)%max:0;

function validPool(privateData,assessment){
  const personalization=privateData?.personalization;
  if(!personalization||personalization.mode!==PERSONALIZATION_MODE)
    deny("failed-precondition","This personalized assessment has no generated task pool.");
  const fingerprint=String(personalization.fingerprint||""),
    publicFingerprint=String(assessment.personalizedTask?.poolFingerprint||""),
    variantIds=Array.isArray(personalization.variantIds)?personalization.variantIds:[];
  if(!fingerprint||fingerprint!==publicFingerprint)
    deny("failed-precondition","The personalized task pool is stale. Ask your teacher to regenerate it.");
  if(variantIds.length<1||variantIds.length>MAX_POOL_SIZE||
     variantIds.length!==Number(assessment.personalizedTask?.poolSize||0))
    deny("failed-precondition","The personalized task pool metadata is incomplete.");
  const clean=variantIds.filter(value=>typeof value==="string"&&/^[a-f0-9]{16,64}$/.test(value));
  if(clean.length!==variantIds.length||new Set(clean).size!==clean.length)
    deny("failed-precondition","The personalized task pool contains invalid or duplicate variant IDs.");
  return {fingerprint,variantIds:clean};
}
function validVariant(data,{variantId,fingerprint}){
  if(!data||data.variantId!==variantId||data.fingerprint!==fingerprint||
     typeof data.prompt!=="string"||data.prompt.trim().length<20||data.prompt.length>12000||
     typeof data.evaluationNotes!=="string"||data.evaluationNotes.trim().length<10||data.evaluationNotes.length>8000)
    deny("failed-precondition","The selected personalized task record is invalid.");
  return data;
}

// Same-scenario resubmission is only for ordinary, still-ungraded coursework.
function legacyStudioResubmissionEligible(assessment,head,gradeExists){
  return assessment?.practicalExam!==true&&assessment?.manualOpenRequired!==true&&
    head?.status==="submitted"&&!gradeExists;
}
function validateLegacyResubmissionSnapshot(input){
  const projectId=String(input.projectId||""),projectTitle=String(input.projectTitle||"").trim(),
    snapshotJson=input.snapshotJson,snapshotHash=String(input.snapshotHash||"");
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)||!projectTitle||projectTitle.length>120||
     typeof snapshotJson!=="string"||Buffer.byteLength(snapshotJson,"utf8")>320000||
     !/^[a-f0-9]{64}$/.test(snapshotHash)||
     createHash("sha256").update(snapshotJson).digest("hex")!==snapshotHash)
    deny("invalid-argument","The project snapshot or its checksum is invalid. Save and retry.");
  let snapshot;
  try{snapshot=JSON.parse(snapshotJson);}catch{deny("invalid-argument","The project snapshot is malformed.");}
  const files=snapshot?.files,order=snapshot?.fileOrder;
  if(snapshot?.schemaVersion!==1||!["java","python","web","csharp","cpp","dart"].includes(snapshot.lang)||
     !files||typeof files!=="object"||Array.isArray(files)||!Array.isArray(order)||
     !order.length||order.length>100||Object.keys(files).length!==order.length||
     new Set(order).size!==order.length||
     order.some(path=>typeof path!=="string"||!path||path.length>220||path.includes("\\")||
       /[\u0000-\u001f\u007f]/.test(path)||path.split("/").some(part=>!part||part==="."||part==="..")||
       !Object.hasOwn(files,path)||typeof files[path]!=="string"))
    deny("invalid-argument","The project snapshot has invalid or missing files.");
  return {projectId,projectTitle,snapshotJson,snapshotHash};
}
function createStudioAssessmentVariantService({db,Timestamp,resolveUser=null}){
  async function assessmentRecord(assessmentId,{requireCurrentPool=true}={}){
    const record=await db.doc("assessments/"+assessmentId).get();
    if(!record.exists)deny("not-found","This assessment is unavailable.");
    const data=record.data();
    if(data.schemaVersion!==3||data.submissionSource!=="studio"||
       data.assessmentFormat!=="studio_code"||
       data.assessmentMode!=="personalized"||
       data.personalizedTask?.enabled!==true||
       data.personalizedTask?.mode!==PERSONALIZATION_MODE)
      deny("failed-precondition","This assessment is not a personalized Adminerva Studio Code task.");
    if(!requireCurrentPool)return {data,pool:null};
    const privateRecord=await db.doc("assessment_private/"+assessmentId).get();
    if(!privateRecord.exists)deny("failed-precondition","This assessment's private personalization configuration is unavailable.");
    const pool=validPool(privateRecord.data(),data);
    return {data,pool};
  }

  async function studentFor(actor,assessment){
    const email=String(actor.token?.email||"").toLowerCase().trim();
    if(!actor.uid||actor.token?.email_verified!==true||!email)
      deny("unauthenticated","Use a verified school account before opening a personalized task.");
    if(!await legacyStudentAccountAllowed({db,uid:actor.uid}))
      deny("permission-denied","This account is not eligible for current legacy classroom access.");
    const resolved=await legacyStudentRecordsForAccount({
      db,uid:actor.uid,email,schoolId:"mcs-manila",maxRecords:50,resolveUser
    });
    const matches=resolved.records.filter(record=>{
      const data=record.data;
      return activeStudent(data)&&Array.isArray(assessment.sectionIds)&&assessment.sectionIds.includes(data.section);
    });
    if(!matches.length)deny("permission-denied","This assessment is not assigned to your verified class.");
    if(matches.length>1){
      const distinct=[...new Set(matches.map(record=>record.data.section))];
      if(distinct.length>1)deny("failed-precondition","This account has multiple matching class records. Open the assignment from My Assessments.");
    }
    const record=matches[0];
    return {id:record.id,...record.data};
  }
  function windowOpen(assessment,section,now){
    const entry=assessment.studioWindows?.[section];
    return Boolean(entry)&&now>=millis(entry.opensAt)&&now<=millis(entry.closesAt);
  }

  async function authorizeAssessmentTeacher(actor,assessment){
    const email=String(actor.token?.email||"").toLowerCase().trim();
    if(!actor.uid||actor.token?.email_verified!==true||!email)
      deny("unauthenticated","Use a verified staff account.");
    if(assessment.ownerUid===actor.uid)return;
    const access=await db.doc("staff_access/"+email).get(),
      data=access.exists?access.data():null;
    if(data?.status==="active"&&data.role==="admin")return;
    if(data?.status==="active"&&data.role==="teacher"&&Array.isArray(data.sections)&&
       Array.isArray(assessment.sectionIds)&&assessment.sectionIds.some(section=>data.sections.includes(section)))return;
    deny("permission-denied","You are not authorized to inspect this personalized assessment.");
  }

  async function authorizeTeacher(actor,assessment,student){
    const email=String(actor.token?.email||"").toLowerCase().trim();
    if(!actor.uid||actor.token?.email_verified!==true||!email)
      deny("unauthenticated","Use a verified staff account.");
    if(assessment.ownerUid===actor.uid)return;
    const access=await db.doc("staff_access/"+email).get();
    const data=access.exists?access.data():null;
    if(data?.status==="active"&&data.role==="admin")return;
    if(data?.status==="active"&&data.role==="teacher"&&Array.isArray(data.sections)&&data.sections.includes(student.section))return;
    deny("permission-denied","You are not authorized to inspect this learner's personalized task.");
  }

  async function recoverRecordedVariant({assessmentId,assessment,studentId,attempt,expectedVariantId}){
    if(!Number.isInteger(attempt)||attempt<1||attempt>30)
      deny("invalid-argument","Attempt number is invalid.");
    if(!expectedVariantId)
      deny("failed-precondition","This historical submission does not contain a personalized variant ID, so Adminerva cannot grade it against an exact scenario.");
    if(!/^[a-f0-9]{16,64}$/.test(expectedVariantId))
      deny("failed-precondition","The personalized variant ID saved with this submission is invalid.");

    let attemptRecord=null;
    const studentIdSafe=Boolean(studentId)&&studentId.length<=512&&studentId!=="."&&studentId!==".."&&
      !studentId.includes("/")&&!/[\u0000-\u001F\u007F]/.test(studentId);
    if(studentIdSafe){
      const variant=await db.doc("studio_assessment_variants/"+studentId+"_"+assessmentId+"/attempts/"+attempt).get();
      if(variant.exists){
        const data=variant.data();
        if(data.assessmentId===assessmentId&&data.studentId===studentId&&data.attempt===attempt&&
           data.variantId===expectedVariantId&&typeof data.prompt==="string"&&data.prompt.trim().length>=20)
          attemptRecord=data;
      }
    }
    if(attemptRecord){
      return {assessmentId,studentId,attempt,variantId:attemptRecord.variantId,prompt:attemptRecord.prompt,
        evaluationNotes:attemptRecord.evaluationNotes||"",poolFingerprint:attemptRecord.poolFingerprint||"",
        createdAt:millis(attemptRecord.createdAt),readOnly:true,historical:true,source:"attempt_record"};
    }

    const privateVariant=await db.doc("assessment_private/"+assessmentId+"/variants/"+expectedVariantId).get();
    if(privateVariant.exists){
      const data=privateVariant.data();
      if(data.variantId===expectedVariantId&&typeof data.prompt==="string"&&data.prompt.trim().length>=20){
        return {assessmentId,studentId,attempt,variantId:expectedVariantId,prompt:data.prompt,
          evaluationNotes:typeof data.evaluationNotes==="string"?data.evaluationNotes:"",
          poolFingerprint:data.fingerprint||assessment?.personalizedTask?.poolFingerprint||"",
          createdAt:millis(data.createdAt),readOnly:true,historical:true,source:"private_pool_fallback"};
      }
    }
    deny("failed-precondition",
      "The exact personalized scenario for this historical submission could not be recovered. The saved variant ID was preserved, but its prompt record is unavailable.");
  }

  return async request=>{
    const actor=request.auth||{},input=request.data||{};

    if(input.action==="inspect_submission"){
      const submissionId=cleanId(input.submissionId,"Submission"),
        submission=await db.doc("studio_submissions/"+submissionId).get();
      if(!submission.exists)deny("not-found","Historical Studio submission unavailable.");
      const head=submission.data()||{},
        assessmentId=cleanId(head.assessmentId,"Assessment"),
        studentId=String(head.studentId||"").trim(),
        attempt=Number(head.revision),
        expectedVariantId=String(head.variantId||"").trim(),
        {data:assessment}=await assessmentRecord(assessmentId,{requireCurrentPool:false});
      await authorizeAssessmentTeacher(actor,assessment);

      const version=await submission.ref.collection("versions").doc(String(attempt)).get();
      if(!version.exists)deny("failed-precondition","The frozen historical submission revision is unavailable.");
      const frozen=version.data()||{};
      if(frozen.assessmentId!==assessmentId||frozen.studentId!==studentId||frozen.revision!==attempt||
         String(frozen.variantId||"")!==expectedVariantId)
        deny("failed-precondition","The historical submission head does not match its frozen revision.");

      return recoverRecordedVariant({assessmentId,assessment,studentId,attempt,expectedVariantId});
    }

    const assessmentId=cleanId(input.assessmentId,"Assessment"),
      inspecting=input.action==="inspect",
      {data:assessment,pool}=await assessmentRecord(assessmentId,{requireCurrentPool:!inspecting});

    if(input.action==="stats"){
      await authorizeAssessmentTeacher(actor,assessment);
      const reservations=await db.collection("studio_assessment_variant_registry/"+assessmentId+"/keys").get(),
        active=new Set(pool.variantIds),learners=new Set(),perSection={};
      let assigned=0;
      reservations.forEach(record=>{
        const data=record.data();
        if(data.poolFingerprint!==pool.fingerprint||!active.has(data.variantId))return;
        assigned++;
        if(data.studentId)learners.add(data.studentId);
        const section=String(data.section||"").trim();
        if(section)perSection[section]=(perSection[section]||0)+1;
      });
      return {
        assessmentId,poolSize:pool.variantIds.length,assigned,
        available:Math.max(0,pool.variantIds.length-assigned),
        uniqueLearners:learners.size,perSection
      };
    }

    if(input.action!=="stats"&&input.action!=="inspect"&&assessment.published===false)
      deny("failed-precondition","This assessment is currently unpublished by your teacher.");

    if(input.action==="inspect"){
      const attempt=Number(input.attempt),
        expectedVariantId=String(input.expectedVariantId||"").trim(),
        studentId=String(input.studentId??"").trim();
      await authorizeAssessmentTeacher(actor,assessment);
      return recoverRecordedVariant({assessmentId,assessment,studentId,attempt,expectedVariantId});
    }

    const student=await studentFor(actor,assessment),now=Date.now(),
      headRef=db.doc("studio_submissions/"+student.id+"_"+assessmentId),
      head=await headRef.get(),headData=head.exists?head.data():null;
    if(input.action==="resubmit"){
      const expectedRevision=Number(input.expectedRevision),variantId=String(input.variantId||""),
        payload=validateLegacyResubmissionSnapshot(input);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||expectedRevision>=30||
         !/^[a-f0-9]{16,64}$/.test(variantId)||input.studentId!==student.id)
        deny("invalid-argument","The current submitted revision and exact student/variant are required.");
      const gradeRef=db.doc("student_grades/"+student.id+"_"+assessmentId),
        root="studio_assessment_variants/"+student.id+"_"+assessmentId+"/attempts/",
        revision=expectedRevision+1,priorRef=db.doc(root+expectedRevision),nextRef=db.doc(root+revision),
        versionRef=db.doc(headRef.path+"/versions/"+revision),
        taskRef=db.doc("assessments/"+assessmentId),studentRef=db.doc("students/"+student.id),
        schoolRef=db.doc("platform_schools/mcs-manila"),accessRef=db.doc("student_access/"+actor.uid);
      let receipt;
      await db.runTransaction(async tx=>{
        const [latest,grade,prior,next,task,profile,version,school,access]=await Promise.all([
          tx.get(headRef),tx.get(gradeRef),tx.get(priorRef),tx.get(nextRef),tx.get(taskRef),tx.get(studentRef),
          tx.get(versionRef),tx.get(schoolRef),tx.get(accessRef)
        ]);
        const current=latest.exists?latest.data():null,
          currentTask=task.exists?task.data():null,source=prior.exists?prior.data():null,
          learner=profile.exists?profile.data():null;
        if(school.exists&&(school.data().compatibilityMode==="v4_only"||
           !["active","pilot"].includes(school.data().state||"active")))
          deny("permission-denied","Historical Studio submissions are not enabled for this school.");
        const email=String(actor.token.email||"").toLowerCase().trim();
        if(!learner||!activeStudent(learner)||String(learner.status||"active")!=="active"||
           (learner.schoolId&&learner.schoolId!=="mcs-manila")||learner.section!==student.section||
           !(String(learner.email||"").toLowerCase()===email||
             (access.exists&&access.data().ownerUid===actor.uid&&
              (!access.data().schoolId||access.data().schoolId==="mcs-manila")&&
              Array.isArray(access.data().studentIds)&&access.data().studentIds.includes(student.id))))
          deny("permission-denied","Your verified legacy class identity changed.");
        if(!current||current.ownerUid!==actor.uid||current.studentId!==student.id||
           current.assessmentId!==assessmentId||current.section!==student.section)
          deny("permission-denied","The stored submission belongs to a different student identity.");
        // Safe retry after a lost response: return the exact committed revision, never create another.
        if(current.revision===revision&&current.variantId===variantId&&
           current.snapshotHash===payload.snapshotHash&&current.projectId===payload.projectId&&version.exists){
          const frozen=version.data();
          if(frozen.ownerUid===actor.uid&&frozen.studentId===student.id&&frozen.assessmentId===assessmentId&&
             frozen.revision===revision&&frozen.variantId===variantId&&frozen.projectId===payload.projectId&&
             frozen.snapshotHash===payload.snapshotHash&&frozen.snapshotJson===payload.snapshotJson){
            receipt={version:revision,status:current.status,legacy:true,alreadyExisted:true};return;
          }
        }
        if(!currentTask||currentTask.schemaVersion!==3||currentTask.published===false||
           currentTask.submissionSource!=="studio"||currentTask.assessmentFormat!=="studio_code"||
           currentTask.personalizedTask?.enabled!==true||currentTask.personalizedTask.mode!==PERSONALIZATION_MODE||
           !Array.isArray(currentTask.sectionIds)||!currentTask.sectionIds.includes(student.section)||
           !windowOpen(currentTask,student.section,Date.now()))
          deny("failed-precondition","The assessment is no longer accepting your Studio work.");
        if(!legacyStudioResubmissionEligible(currentTask,current,grade.exists)||
           current.revision!==expectedRevision||current.variantId!==variantId)
          deny("failed-precondition","This submitted revision is locked or changed. Ask your teacher to reopen it if graded.");
        if(current.snapshotHash===payload.snapshotHash)
          deny("failed-precondition","This exact project revision was already submitted. Make changes before submitting again.");
        if(!source||source.ownerUid!==actor.uid||source.studentId!==student.id||
           source.assessmentId!==assessmentId||source.attempt!==expectedRevision||
           source.variantId!==variantId||source.poolFingerprint!==currentTask.personalizedTask.poolFingerprint||
           typeof source.prompt!=="string"||source.prompt.trim().length<20)
          deny("failed-precondition","The exact submitted personalized task cannot be verified.");
        if(next.exists||version.exists)
          deny("failed-precondition","The next revision already has a task or evidence. Reopen My Assessments.");
        const submittedAt=Timestamp.now(),base={source:"studio",studentId:student.id,assessmentId,
          ownerUid:actor.uid,section:student.section,revision,projectId:payload.projectId,
          variantId,snapshotHash:payload.snapshotHash,submittedAt};
        // All three records are written in one transaction, including the grade absence read.
        tx.create(nextRef,{...source,attempt:revision});
        tx.create(versionRef,{...base,snapshotJson:payload.snapshotJson});
        tx.set(headRef,{...base,projectTitle:payload.projectTitle,status:"submitted",reviewNote:"",reviewedBy:""});
        receipt={version:revision,status:"submitted",legacy:true};
      });
      return receipt;
    }
    let attempt=1,readOnly=false;
    if(headData){
      const revision=Number(headData.revision)||1;
      if(headData.status==="revision_requested")attempt=revision+1;
      else {attempt=revision;readOnly=["submitted","reviewed"].includes(headData.status);}
    }
    if(attempt>30)deny("failed-precondition","The Studio revision limit was reached.");

    const rootRef=db.doc("studio_assessment_variants/"+student.id+"_"+assessmentId),
      variantRef=db.doc(rootRef.path+"/attempts/"+attempt),
      existing=await variantRef.get();
    if(existing.exists){
      const data=existing.data();
      if(data.poolFingerprint!==assessment.personalizedTask.poolFingerprint)
        deny("failed-precondition","The task pool changed after this attempt was issued. Ask your teacher to review the assessment.");
      const canResubmit=headData?.status==="submitted"&&headData.ownerUid===actor.uid&&
        headData.variantId===data.variantId&&windowOpen(assessment,student.section,now)&&
        legacyStudioResubmissionEligible(assessment,headData,
          (await db.doc("student_grades/"+student.id+"_"+assessmentId).get()).exists);
      return {assessmentId,studentId:student.id,attempt,variantId:data.variantId,prompt:data.prompt,
        createdAt:millis(data.createdAt),readOnly:readOnly&&!canResubmit};
    }
    if(readOnly)deny("failed-precondition","The submitted revision has no recorded personalized task.");
    if(!windowOpen(assessment,student.section,now))
      deny("failed-precondition","This personalized task cannot start outside the Studio submission window.");

    let result=null;
    const start=chooseIndex(pool.variantIds.length);
    for(let offset=0;offset<pool.variantIds.length&&!result;offset++){
      const variantId=pool.variantIds[(start+offset)%pool.variantIds.length],
        reservationRef=db.doc("studio_assessment_variant_registry/"+assessmentId+"/keys/"+variantId),
        poolRef=db.doc("assessment_private/"+assessmentId+"/variants/"+variantId);
      try{
        await db.runTransaction(async tx=>{
          const [latestHead,current,reservation,poolRecord]=await Promise.all([
            tx.get(headRef),tx.get(variantRef),tx.get(reservationRef),tx.get(poolRef)
          ]);
          let currentAttempt=1;
          if(latestHead.exists){
            const data=latestHead.data(),revision=Number(data.revision)||1;
            currentAttempt=data.status==="revision_requested"?revision+1:revision;
          }
          if(currentAttempt!==attempt)
            deny("failed-precondition","Submission status changed. Reload the assignment before starting a new task.");
          if(current.exists){result=current.data();return;}
          if(reservation.exists){
            const collision=Error("VARIANT_RESERVED");
            collision.variantReserved=true;throw collision;
          }
          const chosen=validVariant(poolRecord.exists?poolRecord.data():null,{variantId,fingerprint:pool.fingerprint}),
            createdAt=Timestamp.fromMillis(now);
          result={
            assessmentId,studentId:student.id,ownerUid:actor.uid,section:student.section,attempt,
            variantId,prompt:chosen.prompt,evaluationNotes:chosen.evaluationNotes||"",
            poolFingerprint:pool.fingerprint,createdAt
          };
          tx.create(variantRef,result);
          tx.create(reservationRef,{
            assessmentId,variantId,studentId:student.id,attempt,
            poolFingerprint:pool.fingerprint,createdAt
          });
        });
      }catch(error){
        if(error?.variantReserved||String(error?.message||"").includes("VARIANT_RESERVED")){
          continue;
        }
        throw error;
      }
    }
    if(!result)
      deny("resource-exhausted","All personalized task variants are already assigned. Ask your teacher to add more variants.");
    return {assessmentId,studentId:student.id,attempt,variantId:result.variantId,prompt:result.prompt,
      createdAt:millis(result.createdAt),readOnly:false};
  };
}

module.exports={createStudioAssessmentVariantService,PERSONALIZATION_MODE,MAX_POOL_SIZE,validPool,validVariant,legacyStudioResubmissionEligible,validateLegacyResubmissionSnapshot};
