import {app,auth,db} from "../core/firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {collection,doc,getDocFromServer,getDocs,query,where,runTransaction,serverTimestamp} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {snapshotStudioProject,studioDigest,studioEvidenceId,studioSourceDigest,studioSubmissionAllowed} from "./studio-assessment-model.mjs?v=20261121-legacy-recovery";
import {
  currentV4StudioSchool,getV4StudioSubmissionStatus,getV4StudioSubmissionReceipt,listV4StudioAssignments,submitV4StudioProject
} from "./v4-studio-service.mjs?v=20261204-receipt-1";

import {ensureStudentAccessProjection} from "./student-access.mjs?v=20261204-studio-continuity-1";

const button=document.getElementById("studioSubmitAssessment");
if(button){
  const dialog=document.getElementById("studioSubmitDialog");
  const choose=document.getElementById("studioSubmitChoice");
  const state=document.getElementById("studioSubmitStatus");
  const details=document.getElementById("studioSubmitDetails");
  const typeField=document.getElementById("studioSubmitType");
  const classField=document.getElementById("studioSubmitClass");
  const dueField=document.getElementById("studioSubmitDeadline");
  const confirmButton=document.getElementById("studioConfirmSubmit");
  const closeButton=dialog.querySelector("[data-close-studio]"),retryButton=document.getElementById("studioRetrySubmit");
  const choiceField=document.getElementById("studioSubmitChoiceField");
  const close=()=>{if(!busy&&!loadingChoices)dialog.close();};
  let choices=new Map(),busy=false,loadingChoices=false,openedUser=null,schoolMode=null,submissionFailed=false,submissionComplete=false;
  const notice=(text,tone="info")=>{state.textContent=receiptWarning&&tone!=="success"?"No matching receipt was found. Review the current status before submitting again. "+text:text;state.dataset.tone=receiptWarning&&tone==="info"?"warning":tone;};
  const setRetry=visible=>{if(retryButton)retryButton.hidden=!visible;};
  const setBusy=working=>{if(closeButton)closeButton.disabled=working;if(retryButton)retryButton.disabled=working;dialog.setAttribute("aria-busy",String(working));};
  const activeBinding=()=>window.adminervaStudioActiveBinding?.()||null;
  const linkedAssessmentId=()=>String(activeBinding()?.assessment?.assessmentId||"");
  let dialogProjectId=null,dialogScope="",receiptWarning=false;
  // Only the attempted revision reference is retained, never source or grades.
  const pendingMemory=new Map();
  const pendingKey=(uid,projectId,scopeId)=>"Adminerva_Studio_Pending_Receipt_"+JSON.stringify([uid,scopeId,projectId]);
  function pendingReceipt(uid,projectId){
    const key=pendingKey(uid,projectId,dialogScope);
    let value=pendingMemory.get(key);
    if(!value)try{value=JSON.parse(sessionStorage.getItem(key)||"null");}catch{}
    if(!value||value.uid!==uid||value.projectId!==projectId||value.scopeId!==dialogScope||
       !Number.isInteger(value.version)||value.version<1||value.version>30)return null;
    if(value.mode==="v4"&&value.schoolId===dialogScope&&typeof value.taskId==="string"&&
       Number.isInteger(value.projectRevision)&&value.projectRevision>0)return value;
    if(value.mode==="legacy"&&typeof value.studentId==="string"&&typeof value.taskId==="string"&&
       /^[a-f0-9]{64}$/.test(value.snapshotHash||""))return value;
    return null;
  }
  function rememberAttempt(value){
    value={...value,scopeId:dialogScope};
    const key=pendingKey(value.uid,value.projectId,value.scopeId);
    pendingMemory.set(key,value);
    try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}
  }
  function clearAttempt(value){
    if(!value)return;
    const key=pendingKey(value.uid,value.projectId,value.scopeId);
    pendingMemory.delete(key);
    try{sessionStorage.removeItem(key);}catch{}
  }
  async function checkAttempt(attempt){
    if(auth.currentUser?.uid!==attempt.uid)throw Error("The submission account changed.");
    // Check the requested version first, then an already-recorded identical
    // version when the original status permitted an idempotent submission.
    const versions=[attempt.version];
    if(Number.isInteger(attempt.previousVersion)&&attempt.previousVersion>0&&
       attempt.previousVersion!==attempt.version)versions.push(attempt.previousVersion);
    for(const version of versions){
      if(attempt.mode==="v4"){
        const receipt=await getV4StudioSubmissionReceipt({...attempt,version});
        if(receipt?.found===true&&receipt.version===version&&receipt.taskId===attempt.taskId&&
           receipt.projectId===attempt.projectId&&receipt.projectRevision===attempt.projectRevision)
          return {...receipt,alreadyExisted:true};
        if(receipt?.found!==false)throw Error("The school receipt could not be checked.");
      }else{
        const headRef=doc(db,"studio_submissions",studioEvidenceId(attempt.studentId,attempt.taskId));
        const head=await getDocFromServer(headRef);
        if(!head.exists())return null;
        const data=head.data();
        if(data.ownerUid!==attempt.uid||data.studentId!==attempt.studentId||data.assessmentId!==attempt.taskId||
           !Number.isInteger(data.revision))throw Error("The historical receipt identity could not be verified.");
        if(data.revision<version)continue;
        const frozen=await getDocFromServer(doc(db,"studio_submissions",studioEvidenceId(attempt.studentId,attempt.taskId),"versions",String(version)));
        const row=frozen.exists()?frozen.data():null;
        if(row&&row.ownerUid===attempt.uid&&row.studentId===attempt.studentId&&row.assessmentId===attempt.taskId&&
           row.projectId===attempt.projectId&&row.revision===version&&row.snapshotHash===attempt.snapshotHash)
          return {version,alreadyExisted:true,legacy:true};
      }
      if(auth.currentUser?.uid!==attempt.uid)throw Error("The submission account changed.");
    }
    return null;
  }
  function finishReceipt(receipt,attempt=null){
    if(!Number.isInteger(receipt?.version)||receipt.version<1)throw Error("The server did not return a verified submission receipt.");
    clearAttempt(attempt);submissionComplete=true;submissionFailed=false;setRetry(false);
    if(closeButton)closeButton.textContent="Done";
    confirmButton.textContent="Submitted";
    notice(receipt.alreadyExisted
      ?"Version "+receipt.version+" is confirmed. No additional submission was sent."
      :"Version "+receipt.version+" submitted successfully. Your working project remains separate.","success");
    if(attempt)document.dispatchEvent(new CustomEvent("adminerva:studio-submitted",{detail:{
      assessmentId:attempt.taskId,taskId:attempt.taskId,version:receipt.version,
      ...(attempt.mode==="v4"?{schoolId:attempt.schoolId}:{studentId:attempt.studentId,revision:receipt.version})
    }}));
  }

  function v4Allowed(choice){
    if(!choice?.task||!choice.status||choice.status.error)return false;
    if(["archived","cancelled"].includes(choice.task.lifecycle))return false;
    if(choice.task.manualOpenRequired===true&&choice.task.manualAccessState!=="open")return false;
    if(choice.status.status==="reopened"){
      if(choice.task.windowStatus==="upcoming")return false;
      if(Number(choice.status.revisionDueAt||0)>Date.now())return true;
      if(choice.task.allowLateSubmissions===true)return true;
      return !choice.task.submissionDeadlinePassed&&Number(choice.task.dueAt||0)>Date.now();
    }
    if(choice.status.submitted&&choice.status.status!=="reopened"&&choice.status.canResubmit!==true)return false;
    if(choice.task.submissionDeadlinePassed===true||
       (Number(choice.task.dueAt)>0&&Number(choice.task.dueAt)<Date.now()&&choice.task.allowLateSubmissions!==true))
      return false;
    return choice.task.windowStatus==="open";
  }
  async function loadV4(){
    const school=await currentV4StudioSchool();
    schoolMode=school?.compatibilityMode||null;
    if(!school){
      if(activeBinding()?.assessment?.assessmentOrigin==="school"||document.getElementById("adminerva-nav")?.dataset.v4OnlyStudent==="true")throw Error("Reconnect your verified school before submitting.");
      return false;
    }
    const binding=activeBinding()?.assessment||null;
    if(binding?.assessmentOrigin==="legacy")return true;
    const linked=linkedAssessmentId(),tasks=await listV4StudioAssignments(linked);
    if(!Array.isArray(tasks))throw Error("Verified school assignments are unavailable.");
    const studioTasks=tasks.filter(item=>
      item.submissionSource==="studio"&&(!linked||item.taskId===linked)&&
      (item.manualOpenRequired!==true||(
        binding?.provisionedBy==="assessment-launch"&&
        (binding.taskId||binding.assessmentId)===item.taskId&&
        Number(binding.sessionEpoch||0)===Number(item.manualSessionEpoch||0)
      )));
    // Manual practical exams are submitted only from their own active session
    // project. Do not offer a misleading generic-project submission choice.
    const rows=new Array(studioTasks.length);let next=0;
    const worker=async()=>{while(next<studioTasks.length){
      const index=next++,task=studioTasks[index];let submissionStatus=null;
      try{submissionStatus=await getV4StudioSubmissionStatus(task.taskId);}
      catch(error){submissionStatus={error:error?.message||"Status unavailable"};}
      rows[index]={mode:"v4",task,status:submissionStatus,school};
    }};
    await Promise.all(Array.from({length:Math.min(5,studioTasks.length)},worker));
    if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
    for(const row of rows)choices.set("v4:"+row.task.taskId,row);
    return true;
  }
  // Ordinary historical tasks may accept an existing personal project from the
  // exact assessment launch, but only with a verified matching assigned variant.
  // Never treat a URL as a practical-exam binding or override another assignment.
  function legacyPersonalizedRouteAllowed(assessment,binding,routeId){
    const linked=String(binding?.assessmentId||"");
    if(linked)return linked===assessment.id&&binding?.assessmentOrigin!=="school";
    return assessment.practicalExam!==true&&assessment.manualOpenRequired!==true&&
      binding?.assessmentOrigin!=="school"&&routeId===assessment.id;
  }
  function legacyPersonalizedVariantMatches(assessment,student,variant){
    return variant?.canonicalV4!==true&&variant?.assessmentId===assessment.id&&
      variant?.studentId===student.id&&typeof variant?.variantId==="string"&&
      variant.variantId.length>0&&Number.isInteger(variant.attempt)&&variant.attempt>0;
  }
  const legacyRouteAllowed=assessment=>legacyPersonalizedRouteAllowed(assessment,
    activeBinding()?.assessment,new URL(location.href).searchParams.get("assessment"));
  function legacyAllowed(choice,variant=window.adminervaStudioAssessmentVariant){
    if(!choice?.status||choice.status.error)return {allowed:false,reason:"Submission status is unavailable. Check status again."};
    const {assessment,student,status}=choice;
    if(assessment.personalizedTask?.enabled===true&&variant?.studentId&&variant.studentId!==student.id)
      return {allowed:false,reason:"Choose the class associated with your assigned personalized task."};
    if(status.submitted&&status.ownerUid!==openedUser)
      return {allowed:false,reason:"This earlier submission belongs to your previous login. Your teacher can review it, but revision access needs account recovery."};
    if(status.submitted&&status.status!=="revision_requested"&&
       (status.status!=="submitted"||assessment.practicalExam===true||assessment.manualOpenRequired===true||
        (assessment.personalizedTask?.enabled===true&&variant?.readOnly===true)))
      return {allowed:false,reason:"Revision "+status.version+" is locked. Ask your teacher to reopen it."};
    if(status.version>=30)return {allowed:false,reason:"The revision limit has been reached. Ask your teacher for assistance."};
    return studioSubmissionAllowed(assessment,student.section);
  }
  async function legacyStatus(student,assessment){
    try{
      const head=await getDocFromServer(doc(db,"studio_submissions",studioEvidenceId(student.id,assessment.id)));
      if(!head.exists())return {submitted:false,status:"not_submitted",version:0};
      const data=head.data();
      if(data.studentId!==student.id||data.assessmentId!==assessment.id||!Number.isInteger(data.revision))
        throw Error("The submission identity could not be verified.");
      return {submitted:true,status:data.status,version:data.revision,ownerUid:data.ownerUid,variantId:data.variantId||""};
    }catch(error){return {error:error?.message||"Status unavailable"};}
  }
  async function loadLegacy(user){
    if(!user.emailVerified||!user.email)throw Error("Sign in with a verified school account for historical assignments.");
    const access=await ensureStudentAccessProjection();
    if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
    const ids=new Set(access.studentIds||[]);
    const students=(access.profiles||[]).filter(profile=>ids.has(profile.id));
    let count=0;
    for(const student of students){
      const linked=linkedAssessmentId();
      const tasks=linked?{docs:[await getDocFromServer(doc(db,"assessments",linked))]}:
        await getDocs(query(collection(db,"assessments"),where("sectionIds","array-contains",student.section)));
      if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
      for(const taskDoc of tasks.docs){
        if(!taskDoc.exists())continue;
        const assessment={id:taskDoc.id,...taskDoc.data()};
        if(assessment.schemaVersion!==3||assessment.submissionSource!=="studio"||assessment.published===false||
          !Array.isArray(assessment.sectionIds)||!assessment.sectionIds.includes(student.section)||
          (linkedAssessmentId()&&assessment.id!==linkedAssessmentId()))continue;
        const key="legacy:"+studioEvidenceId(student.id,assessment.id);
        const status=await legacyStatus(student,assessment);
        if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
        choices.set(key,{mode:"legacy",student,assessment,status});
        count++;
      }
    }
    return count;
  }
  const load=async()=>{
    const user=auth.currentUser;
    if(!user?.uid)throw Error("Sign in with your school account.");
    openedUser=user.uid;schoolMode=null;submissionFailed=false;submissionComplete=false;
    choices=new Map();choose.replaceChildren();setRetry(false);
    if(closeButton)closeButton.textContent="Close";
    confirmButton.textContent="Submit project";
    for(const field of [typeField,classField,dueField])if(field)field.textContent="—";
    if(details)details.textContent="Checking assigned assessments and submission windows…";
    notice("Loading available Studio assessments…");
    let v4Known=false,v4Error=null;
    try{v4Known=await loadV4();}
    catch(error){v4Error=error;console.warn("V4 assignment discovery unavailable:",error?.message||error);}
    // Keep legacy assignments visible until MCS data cutover is completed. This
    // avoids hiding active 3.0 tasks while V4 memberships are being provisioned.
    const binding=activeBinding()?.assessment;
    try{if(!v4Error&&schoolMode!=="v4_only"&&binding?.assessmentOrigin!=="school"&&(!linkedAssessmentId()||!choices.size))await loadLegacy(user);}
    catch(error){
      if(!v4Known)throw error;
      console.warn("Legacy Studio assignment discovery unavailable:",error?.message||error);
    }
    if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
    if(!choices.size){
      if(v4Error)throw Error("School assignments could not be checked. Check your connection and try again.");
      if(v4Known)throw Error("No matching Studio assessment is available in your verified school classes.");
      throw Error("No Studio assessments are assigned to your classes. Check My Assessments or ask your teacher.");
    }
    const start=new Option("Choose an assessment…","");start.disabled=true;start.selected=true;choose.add(start);
    for(const [key,choice] of choices){
      if(choice.mode==="v4"){
        const task=choice.task,extra=v4Allowed(choice)?"":!choice.status||choice.status.error?" · Status unavailable":choice.status.submitted&&choice.status.status!=="reopened"&&choice.status.canResubmit!==true?" · Submitted · locked":task.windowStatus==="upcoming"?" · Not open yet":
          choice.status?.status==="reopened"?" · Revision extension expired":" · Deadline passed";
        choose.add(new Option(task.title+extra,key));
      }else{
        const {student,assessment}=choice;
        choose.add(new Option(assessment.title+" · "+student.section+
          (choice.status?.error?" · Status unavailable":choice.status?.submitted?" · Revision "+choice.status.version:""),key));
      }
    }
    const linkedId=linkedAssessmentId();
    const matching=[...choices].filter(([,choice])=>!linkedId||
      (choice.mode==="v4"?choice.task.taskId:choice.assessment.id)===linkedId);
    // A single verified choice needs no repeated selection. Where a historical
    // learner has more than one eligible profile, show the actual sections.
    choose.value=matching.length===1?matching[0][0]:"";
    choose.disabled=matching.length===1;
    if(choiceField)choiceField.hidden=matching.length===1;
    choose.title="";
    notice(matching.length?"Review the assessment and submit your current project.":"No matching assessment is available.");
    syncExamChoice();
  };
  function syncExamChoice(){
    const chosen=choices.get(choose.value);
    if(busy||loadingChoices||auth.currentUser?.uid!==openedUser||activeBinding()?.projectId!==dialogProjectId||submissionFailed||submissionComplete){confirmButton.disabled=true;return;}
    setRetry(false);confirmButton.textContent="Submit project";
    if(!chosen){
      confirmButton.disabled=true;
      if(details)details.textContent="Choose an assessment to view its type and submission window.";
      if(typeField)typeField.textContent="—";
      if(classField)classField.textContent="—";
      if(dueField)dueField.textContent="—";
      return;
    }
    if(chosen.mode==="v4"){
      const task=chosen.task;
      const deadline=Number(chosen.status?.status==="reopened"&&chosen.status.revisionDueAt?chosen.status.revisionDueAt:task.dueAt);
      const deadlineLabel=Number.isFinite(deadline)&&deadline>0
        ?new Date(deadline).toLocaleString():"Not provided";
      const type=task.personalizedTask?.enabled===true?"Personalized school task":"School Studio project";
      if(details)details.textContent=task.title+
        (chosen.status?.status==="reopened"?" · Teacher-requested revision":"");
      if(typeField)typeField.textContent=type;
      if(classField)classField.textContent=String(task.offeringName||task.sectionName||task.subject||"Assigned school class");
      if(dueField)dueField.textContent=deadlineLabel;
      if(!chosen.status||chosen.status.error){confirmButton.disabled=true;setRetry(true);notice("Submission status could not be verified. Check status again.","error");return;}
      if(chosen.status.submitted&&chosen.status.status!=="reopened"&&chosen.status.canResubmit!==true){confirmButton.disabled=true;notice("Submitted version "+(chosen.status.version||"recorded")+" is locked. Your teacher must reopen it before you submit again.","warning");return;}
      if(chosen.status.version>=30){confirmButton.disabled=true;notice("The revision limit has been reached. Ask your teacher for assistance.","warning");return;}
      if(task.personalizedTask?.enabled===true&&linkedAssessmentId()!==task.taskId){
        confirmButton.disabled=true;
        notice("Open this personalized assessment from My Assignments first so Adminerva can issue your unique task.");
        return;
      }
      if(task.personalizedTask?.enabled===true&&
         (window.adminervaStudioAssessmentVariant?.assessmentId!==task.taskId||
          window.adminervaStudioAssessmentVariant?.canonicalV4!==true)){
        confirmButton.disabled=true;
        notice(window.adminervaStudioAssessmentContext?.status==="unavailable"?"Your personalized task could not load. Open the Task panel and retry.":"Your personalized task is loading. Check the Task panel.");
        return;
      }
      const allowed=v4Allowed(chosen);
      confirmButton.disabled=!allowed;
      if(allowed&&chosen.status.submitted)confirmButton.textContent="Submit new revision";
      if(allowed&&chosen.status.canResubmit===true){notice("Version "+chosen.status.version+" is submitted. You may send an improved version before grading.");return;}
      if(allowed&&chosen.status?.status==="reopened")
        notice("Your teacher reopened this submission. Send a new version when your changes are ready.");
      else notice(allowed
        ?"Ready to submit: your saved project files, diagrams and database will be frozen as a revision."
        :task.windowStatus==="upcoming"?"This school assessment has not opened yet.":"The school submission window is closed.");
      return;
    }
    const task=chosen.assessment;
    const deployment=(task.deployments||[]).find(item=>item.section===chosen.student.section);
    const deadline=deployment?.deadlineEnabled===false||!deployment?.deadline
      ?"No deadline configured":new Date(deployment.deadline).toLocaleString();
    const type=task.practicalExam===true?"Practical exam":
      task.personalizedTask?.enabled===true?"Personalized task":"Studio project";
    if(details)details.textContent=task.title;
    if(typeField)typeField.textContent=type;
    if(classField)classField.textContent=String(chosen.student.section||"Assigned class");
    if(dueField)dueField.textContent=deadline;
    if((task?.practicalExam===true||task?.manualOpenRequired===true)&&linkedAssessmentId()!==task.id){
      confirmButton.disabled=true;
      notice("To start a practical exam, open the assignment in My Assessments, then choose Open Adminerva Studio. Exam restrictions must begin before you work.");
      return;
    }
    if(task?.personalizedTask?.enabled===true&&!legacyRouteAllowed(task)){
      confirmButton.disabled=true;
      notice("This assessment has a personalized task. Open it from My Assessments so Adminerva can issue your unique version before you submit.");
      return;
    }
    if(task?.personalizedTask?.enabled===true&&
      !legacyPersonalizedVariantMatches(task,chosen.student,window.adminervaStudioAssessmentVariant)){
      confirmButton.disabled=true;
      const variant=window.adminervaStudioAssessmentVariant;
      notice(variant?.assessmentId===task.id&&variant?.studentId!==chosen.student.id
        ?"Choose the class associated with your assigned personalized task."
        :window.adminervaStudioAssessmentContext?.status==="unavailable"
          ?"Your personalized task could not load. Save your work, then reopen this assessment and retry."
          :"Verifying your existing personalized task. Your project remains unchanged.");
      return;
    }
    // Submission choices are not authoritative for the editor exam policy.
    const eligibility=legacyAllowed(chosen);
    confirmButton.disabled=!eligibility.allowed;
    if(chosen.status?.error)setRetry(true);
    if(eligibility.allowed&&chosen.status?.submitted)confirmButton.textContent="Submit new revision";
    notice(eligibility.allowed
      ?chosen.status?.submitted?"Revision "+chosen.status.version+" is recorded. Your new submission will preserve it.":"Ready to submit your current project."
      :eligibility.reason,eligibility.allowed?"info":"warning");
  }
  choose.addEventListener("change",syncExamChoice);
  for(const event of ["adminerva:studio-variant-ready","adminerva:studio-assessment-context"])
    window.addEventListener(event,()=>{if(dialog.open&&!busy&&!loadingChoices)syncExamChoice();});
  async function reloadChoices(){
    if(busy||loadingChoices)return;
    if(activeBinding()?.projectId!==dialogProjectId||activeBinding()?.policyPending){
      confirmButton.disabled=true;setRetry(false);notice("The active project changed. Close this form and open the intended project.","error");return;
    }
    loadingChoices=true;button.disabled=true;confirmButton.disabled=true;setBusy(true);
    try{
      const uid=auth.currentUser?.uid;
      openedUser=uid;
      dialogScope=(await currentV4StudioSchool())?.schoolId||"legacy";
      if(auth.currentUser?.uid!==uid)throw Error("The submission account changed.");
      const attempt=pendingReceipt(uid,dialogProjectId);
      let unconfirmed=false;
      if(attempt){
        notice("Checking the previous submission receipt…");
        const receipt=await checkAttempt(attempt);
        if(auth.currentUser?.uid!==uid)throw Error("The submission account changed.");
        if(receipt){finishReceipt(receipt,attempt);return;}
        clearAttempt(attempt);unconfirmed=true;
      }
      const captured=window.adminervaStudioSubmissionState({persist:false});
      const projectName=document.getElementById("studioSubmitProjectName");
      if(projectName)projectName.textContent="Project: "+captured.project.title+" · "+Object.keys(captured.state?.files||{}).length+" files";
      await load();
      if(unconfirmed)receiptWarning=true;
    }
    catch(error){submissionFailed=true;choices.clear();choose.replaceChildren();setRetry(true);notice(error?.message||"Assignments or receipt could not load. Check status again.","error");}
    finally{loadingChoices=false;button.disabled=false;setBusy(false);syncExamChoice();}
  }
  button.addEventListener("click",()=>{
    if(busy||loadingChoices||dialog.open)return;
    const current=activeBinding();
    if(!current||current.policyPending)return alert("Open a verified project before submitting.");
    dialogProjectId=current.projectId;receiptWarning=false;
    if(!window.adminervaStudioSubmissionState)return alert("The project editor is still initializing.");
    if(choiceField)choiceField.hidden=false;
    dialog.showModal();void reloadChoices();
  });
  retryButton?.addEventListener("click",()=>void reloadChoices());
  dialog.querySelector("[data-close-studio]")?.addEventListener("click",close);
  dialog.addEventListener("cancel",event=>{if(busy||loadingChoices)event.preventDefault();});
  // Opening a linked assessment displays its instructions in the task sheet.
  // Never interrupt the editor with a submission confirmation before work starts.

  async function submitV4(chosen,captured){
    const task=chosen.task;
    const owner=captured.project?.assessment;
    if(owner?.assessmentId&&owner.assessmentId!==task.taskId)
      throw Error("This Studio project belongs to another assessment. Open the assigned project from My Assignments.");
    if(!v4Allowed(chosen))throw Error("This school submission window is not open.");
    if(!Object.keys(captured.state?.files||{}).length)throw Error("The project has no files to submit.");
    notice("Confirming the latest project files in school cloud storage…");
    // The editor owns saving; submit only the single confirmed cloud revision.
    const confirmed=await window.adminervaFlushStudioSubmission?.(captured.project.id);
    if(!confirmed)throw Error("School cloud saving is not ready. Keep your project open and retry.");
    const uid=auth.currentUser?.uid;
    if(!uid||uid!==openedUser||confirmed.projectId!==captured.project.id||confirmed.schoolId!==chosen.school.schoolId)
      throw Error("The active project or school changed. Reopen this assignment before submitting.");
    const version=(chosen.status.version||0)+1;
    rememberAttempt({mode:"v4",uid,schoolId:confirmed.schoolId,taskId:task.taskId,
      projectId:confirmed.projectId,projectRevision:confirmed.revision,version,
      previousVersion:chosen.status.status==="submitted"?version-1:0});
    notice("Freezing the school-confirmed project revision for assessment…");
    const receipt=await submitV4StudioProject({task,saved:confirmed,uid,expectedVersion:version-1});
    if(!Number.isInteger(receipt?.version)||receipt.version<1)throw Error("The server did not return a verified submission receipt.");
    return receipt;
  }
  async function submitLegacy(chosen,captured,uid){
    const {student,assessment}=chosen;
    const owner=captured.project?.assessment;
    if(owner?.assessmentId&&owner.assessmentId!==assessment.id)
      throw Error("This Studio project belongs to another assessment. Open the assigned project from My Assessments.");
    if((assessment.practicalExam===true||assessment.manualOpenRequired===true)&&linkedAssessmentId()!==assessment.id)
      throw Error("Open this practical exam from My Assessments before working on it.");
    if(assessment.personalizedTask?.enabled===true&&!legacyRouteAllowed(assessment))
      throw Error("Open this personalized task from My Assessments before submitting.");
    if(assessment.personalizedTask?.enabled===true&&
      !legacyPersonalizedVariantMatches(assessment,student,window.adminervaStudioAssessmentVariant))
      throw Error("Your personalized task is still loading. Wait for the task panel before submitting.");
    const eligibility=studioSubmissionAllowed(assessment,student.section);
    if(!eligibility.allowed)throw Error(eligibility.reason);
    const sourceDigest=await studioSourceDigest(captured.state);
    const snapshot=snapshotStudioProject(captured.project,captured.state,{sourceDigest});
    const hash=await studioDigest(snapshot.json);
    // The submission dialog is the confirmation; no second browser prompt.
    const evidenceId=studioEvidenceId(student.id,assessment.id);
    const headRef=doc(db,"studio_submissions",evidenceId);
    const baseVersion=chosen.status.version||0;
    const attempt={mode:"legacy",uid,studentId:student.id,taskId:assessment.id,
      projectId:captured.project.id,snapshotHash:hash,version:baseVersion+1,
      previousVersion:chosen.status.status==="submitted"?baseVersion:0};
    if(assessment.personalizedTask?.enabled===true){
      const prior=await getDocFromServer(headRef);
      if(prior.exists()&&prior.data().status==="submitted"){
        const previous=prior.data();
        if(previous.ownerUid===uid&&previous.studentId===student.id&&previous.assessmentId===assessment.id&&
           previous.projectId===captured.project.id&&previous.snapshotHash===hash){
          rememberAttempt({...attempt,version:previous.revision,previousVersion:0});
          return {version:previous.revision,status:"submitted",legacy:true,alreadyExisted:true};
        }
        if(assessment.practicalExam===true||assessment.manualOpenRequired===true)
          throw Error("Your teacher must reopen this practical examination before a new submission.");
        const assigned=window.adminervaStudioAssessmentVariant;
        if(auth.currentUser?.uid!==uid)throw Error("Account changed. No new submission was committed.");
        const resubmit=httpsCallable(getFunctions(app,"asia-southeast1"),"studioAssessmentVariant");
        notice("Freezing the next revision with your original personalized task…");
        rememberAttempt({...attempt,version:prior.data().revision+1,previousVersion:prior.data().revision});
        const receipt=(await resubmit({action:"resubmit",assessmentId:assessment.id,studentId:student.id,
          expectedRevision:prior.data().revision,variantId:assigned?.variantId||"",
          projectId:captured.project.id,projectTitle:captured.project.title,
          snapshotHash:hash,snapshotJson:snapshot.json})).data;
        if(!receipt||!Number.isInteger(receipt.version)||receipt.version!==prior.data().revision+1)
          throw Error("The submission receipt could not be verified. Reopen the form to check its status.");
        return receipt;
      }
    }
    rememberAttempt(attempt);
    const revision=await runTransaction(db,async tx=>{
      const [head,task]=await Promise.all([tx.get(headRef),tx.get(doc(db,"assessments",assessment.id))]);
      if(auth.currentUser?.uid!==uid)throw Error("Account changed. No new submission was committed.");
      if(!task.exists())throw Error("The assessment was removed.");
      const current=task.data(),gate=studioSubmissionAllowed(current,student.section);
      if(!gate.allowed)throw Error(gate.reason);
      if(current.schemaVersion!==3||current.submissionSource!=="studio")
        throw Error("This assessment no longer accepts Studio submissions.");
      const personalized=current.personalizedTask?.enabled===true;
      if(head.exists()&&personalized&&head.data().status!=="revision_requested")
        throw Error("Submission status changed. Close and reopen this form to verify your current revision.");
      if(head.exists()&&!personalized&&!["submitted","revision_requested"].includes(head.data().status))
        throw Error("Your previous submission is under review. Ask your instructor to request a revision first.");
      if(head.exists()&&head.data().snapshotHash===hash&&head.data().status==="submitted"&&
         head.data().ownerUid===uid&&head.data().studentId===student.id&&
         head.data().assessmentId===assessment.id&&head.data().projectId===captured.project.id)
        return {version:head.data().revision,alreadyExisted:true};
      if(head.exists()&&head.data().snapshotHash===hash)
        throw Error("This exact project revision was already submitted. Make changes before submitting again.");
      const next=head.exists()?head.data().revision+1:1;
      if(next!==attempt.version)throw Error("Another revision was recorded. Check status before submitting again.");
      if(next>30)throw Error("The revision limit was reached. Ask your instructor for assistance.");
      const assigned=window.adminervaStudioAssessmentVariant;
      if(personalized&&(!assigned||assigned.assessmentId!==assessment.id||
        assigned.studentId!==student.id||assigned.attempt!==next||!assigned.variantId))
        throw Error("Your personalized task does not match this submission attempt. Reopen the assessment before submitting.");
      const variantId=personalized?String(assigned.variantId):"";
      const versionRef=doc(db,"studio_submissions",evidenceId,"versions",String(next));
      const submittedAt=serverTimestamp();
      tx.set(versionRef,{source:"studio",studentId:student.id,assessmentId:assessment.id,
        ownerUid:uid,section:student.section,revision:next,projectId:captured.project.id,
        variantId,snapshotHash:hash,snapshotJson:snapshot.json,submittedAt});
      tx.set(headRef,{source:"studio",studentId:student.id,assessmentId:assessment.id,
        ownerUid:uid,section:student.section,revision:next,projectId:captured.project.id,
        projectTitle:captured.project.title.slice(0,120),variantId,snapshotHash:hash,
        status:"submitted",reviewNote:"",reviewedBy:"",submittedAt});
      return {version:next,alreadyExisted:false};
    });
    return {...revision,status:"submitted",legacy:true};
  }
  confirmButton.addEventListener("click",async()=>{
    if(busy||loadingChoices||submissionFailed||submissionComplete||auth.currentUser?.uid!==openedUser)return;
    if(activeBinding()?.projectId!==dialogProjectId||activeBinding()?.policyPending)return notice("The active project changed. Close and reopen submission.");
    const chosen=choices.get(choose.value),uid=auth.currentUser?.uid;
    if(!chosen||!uid)return notice("Choose an available assessment first.");
    let captured;
    try{captured=window.adminervaStudioSubmissionState({persist:chosen.mode==="legacy"});
      if(captured.project.id!==dialogProjectId)throw Error("The active project changed. Close and reopen submission.");}
    catch(error){return notice(error.message);}
    if(chosen.mode==="v4"&&!v4Allowed(chosen))return notice("This assessment is not available for submission.","warning");
    if(chosen.mode==="legacy"&&!legacyAllowed(chosen).allowed)return syncExamChoice();
    receiptWarning=false;busy=true;confirmButton.disabled=true;choose.disabled=true;setBusy(true);setRetry(false);
    confirmButton.textContent="Submitting…";
    try{
      const receipt=chosen.mode==="v4"?await submitV4(chosen,captured):await submitLegacy(chosen,captured,uid);
      if(auth.currentUser?.uid!==uid)return;
      if(!Number.isInteger(receipt?.version)||receipt.version<1)throw Error("The server did not return a verified submission receipt.");
      finishReceipt(receipt,pendingReceipt(uid,dialogProjectId));
    }catch(error){
      if(auth.currentUser?.uid!==uid)return;
      const attempt=pendingReceipt(uid,dialogProjectId);
      if(attempt){
        notice("Checking whether the server recorded your submission…");
        try{
          const receipt=await checkAttempt(attempt);
          if(auth.currentUser?.uid!==uid)return;
          if(receipt){finishReceipt(receipt,attempt);return;}
        }catch{/* Keep the reference for the existing retry action. */}
      }
      if(auth.currentUser?.uid!==uid)return;
      submissionFailed=true;
      setRetry(true);confirmButton.textContent="Submit project";
      notice("Submission not confirmed: "+String(error?.message||"Submission failed")+
        ". Check status before sending again. Your earlier submitted revisions are unchanged.","error");
    }finally{
      busy=false;setBusy(false);
      choose.disabled=choices.size===1||submissionComplete;
      syncExamChoice();
    }
  });
  onAuthStateChanged(auth,user=>{
    if(dialog.open&&openedUser&&openedUser!==user?.uid){
      choices.clear();choose.replaceChildren();confirmButton.disabled=true;setRetry(false);submissionFailed=true;
      notice("Account changed. Close and reopen the submission form.","error");
    }
  });
}
