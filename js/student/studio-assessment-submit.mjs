import {app,auth,db} from "../core/firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {collection,doc,getDocFromServer,getDocs,query,where,runTransaction,serverTimestamp} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {snapshotStudioProject,studioDigest,studioEvidenceId,studioSourceDigest,studioSubmissionAllowed} from "./studio-assessment-model.mjs?v=20261121-legacy-recovery";
import {
  currentV4StudioSchool,getV4StudioSubmissionStatus,listV4StudioAssignments,submitV4StudioProject
} from "./v4-studio-service.mjs?v=20261204-exact-discovery-1";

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
  const close=()=>{if(!busy&&!loadingChoices)dialog.close();};
  let choices=new Map(),busy=false,loadingChoices=false,openedUser=null,usingV4=false,schoolMode=null,submissionFailed=false,submissionComplete=false;
  const notice=text=>{state.textContent=text;};
  const activeBinding=()=>window.adminervaStudioActiveBinding?.()||null;
  const linkedAssessmentId=()=>String(activeBinding()?.assessment?.assessmentId||"");
  let dialogProjectId=null;

  function v4Allowed(choice){
    if(!choice?.task||!choice.status||choice.status.error)return false;
    if(choice.task.manualOpenRequired===true&&choice.task.manualAccessState!=="open")return false;
    if(choice.status.status==="reopened"&&Number(choice.status.revisionDueAt||0)>Date.now())return true;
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
    usingV4=true;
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
  async function loadLegacy(user){
    if(!user.emailVerified||!user.email)throw Error("Sign in with a verified school account for historical assignments.");
    const access=await ensureStudentAccessProjection();
    if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
    const ids=new Set(access.studentIds||[]);
    const students=(access.profiles||[]).filter(profile=>ids.has(profile.id));
    let count=0;
    for(const student of students){
      const tasks=await getDocs(query(collection(db,"assessments"),where("sectionIds","array-contains",student.section)));
      if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
      for(const taskDoc of tasks.docs){
        const assessment={id:taskDoc.id,...taskDoc.data()};
        if(assessment.schemaVersion!==3||assessment.submissionSource!=="studio"||
          (linkedAssessmentId()&&assessment.id!==linkedAssessmentId()))continue;
        const key="legacy:"+studioEvidenceId(student.id,assessment.id);
        choices.set(key,{mode:"legacy",student,assessment});
        count++;
      }
    }
    return count;
  }
  const load=async()=>{
    const user=auth.currentUser;
    if(!user?.uid)throw Error("Sign in with your school account.");
    openedUser=user.uid;usingV4=false;schoolMode=null;submissionFailed=false;submissionComplete=false;
    choices=new Map();choose.replaceChildren();
    if(details)details.textContent="Checking assigned assessments and submission windows…";
    notice("Loading available Studio assessments…");
    let v4Known=false,v4Error=null;
    try{v4Known=await loadV4();}
    catch(error){v4Error=error;console.warn("V4 assignment discovery unavailable:",error?.message||error);}
    // Keep legacy assignments visible until MCS data cutover is completed. This
    // avoids hiding active 3.0 tasks while V4 memberships are being provisioned.
    let legacyCount=0;
    const binding=activeBinding()?.assessment;
    try{if(!v4Error&&schoolMode!=="v4_only"&&binding?.assessmentOrigin!=="school"&&(!linkedAssessmentId()||!choices.size))legacyCount=await loadLegacy(user);}
    catch(error){
      if(!v4Known)throw error;
      console.warn("Legacy Studio assignment discovery unavailable:",error?.message||error);
    }
    if(auth.currentUser?.uid!==openedUser)throw Error("Account changed while loading.");
    if(!choices.size){
      if(v4Error)throw Error("School assignments could not be checked. Your project remains saved; retry when connected.");
      if(v4Known)throw Error("No Studio assessments are assigned to your verified school classes.");
      if(v4Error)throw Error("School assignments could not be checked. Your project remains saved; retry when connected.");
      throw Error("No Studio assessments are assigned to your classes. Check My Assessments or ask your teacher.");
    }
    const start=new Option("Choose an assessment…","");start.disabled=true;start.selected=true;choose.add(start);
    for(const [key,choice] of choices){
      if(choice.mode==="v4"){
        const task=choice.task,extra=v4Allowed(choice)?"":!choice.status||choice.status.error?" · Status unavailable":choice.status.submitted&&choice.status.status!=="reopened"&&choice.status.canResubmit!==true?" · Submitted · locked":task.windowStatus==="upcoming"?" · Not open yet":
          choice.status?.status==="reopened"?" · Revision extension expired":" · Deadline passed";
        choose.add(new Option("[School] "+task.title+extra,key));
      }else{
        const {student,assessment}=choice;
        choose.add(new Option((v4Known?"[Legacy] ":"")+assessment.title+" · "+student.section+
          (studioSubmissionAllowed(assessment,student.section).allowed?"":" · Schedule not currently open"),key));
      }
    }
    const linkedId=linkedAssessmentId();
    if(linkedId){
      for(const [key,choice] of choices){
        const id=choice.mode==="v4"?choice.task.taskId:choice.assessment.id;
        if(id===linkedId){choose.value=key;break;}
      }
      const matched=Boolean(choose.value);
      choose.disabled=true;
      if(!matched){notice("This project is linked to an assessment that is not available. Reopen it from Assignments.");return;}
      choose.title=matched?"This project was created for this assessment.":"";
    }else{
      choose.disabled=false;choose.title="";
    }
    notice(v4Known?
      "School-scoped submissions are available."+(schoolMode==="v4_only"?"":" Legacy tasks remain available during migration."):
      "Choose an assessment. This submission freezes your saved files, diagrams and project database.");
    syncExamChoice();
  };
  function syncExamChoice(){
    const chosen=choices.get(choose.value);
    if(busy||loadingChoices||auth.currentUser?.uid!==openedUser||activeBinding()?.projectId!==dialogProjectId||submissionFailed||submissionComplete){confirmButton.disabled=true;return;}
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
      const deadline=Number(task.dueAt);
      const deadlineLabel=Number.isFinite(deadline)&&deadline>0
        ?new Date(deadline).toLocaleString():"Not provided";
      const type=task.personalizedTask?.enabled===true?"Personalized school task":"School Studio project";
      if(details)details.textContent=task.title+
        (chosen.status?.status==="reopened"?" · Teacher-requested revision":"");
      if(typeField)typeField.textContent=type;
      if(classField)classField.textContent=String(task.offeringName||task.sectionName||task.offeringId||"Assigned school class");
      if(dueField)dueField.textContent=deadlineLabel;
      if(task.personalizedTask?.enabled===true&&linkedAssessmentId()!==task.taskId){
        confirmButton.disabled=true;
        notice("Open this personalized assessment from My Assignments first so Adminerva can issue your unique task.");
        return;
      }
      if(task.personalizedTask?.enabled===true&&
         (window.adminervaStudioAssessmentVariant?.assessmentId!==task.taskId||
          window.adminervaStudioAssessmentVariant?.canonicalV4!==true)){
        confirmButton.disabled=true;
        notice("Your personalized school task is still loading. Wait for the task panel before submitting.");
        return;
      }
      const allowed=v4Allowed(chosen);
      confirmButton.disabled=!allowed;
      if(!chosen.status||chosen.status.error){notice("Submission status could not be verified. Close and reopen this form to retry.");return;}
      if(chosen.status.submitted&&chosen.status.status!=="reopened"&&chosen.status.canResubmit!==true){notice("Submission version "+(chosen.status.version||"recorded")+" is locked. Your teacher must reopen it before a new submission.");return;}
      if(allowed&&chosen.status.canResubmit===true){notice("Your earlier submission is preserved. Submit your improved work while it remains ungraded.");return;}
      if(chosen.status?.status==="reopened"&&Number(chosen.status.revisionDueAt)>Date.now())
        notice("Revision requested by your teacher. This submission creates a new immutable project version with its issued personalized task.");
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
    if(task?.practicalExam&&linkedAssessmentId()!==task.id){
      confirmButton.disabled=true;
      notice("To start a practical exam, open the assignment in My Assessments, then choose Open Adminerva Studio. Exam restrictions must begin before you work.");
      return;
    }
    if(task?.personalizedTask?.enabled===true&&linkedAssessmentId()!==task.id){
      confirmButton.disabled=true;
      notice("This assessment has a personalized task. Open it from My Assessments so Adminerva can issue your unique version before you submit.");
      return;
    }
    if(task?.personalizedTask?.enabled===true&&
      window.adminervaStudioAssessmentVariant?.assessmentId!==task.id){
      confirmButton.disabled=true;
      notice("Your personalized task is still loading. Wait for the task panel before submitting.");
      return;
    }
    // Submission choices are not authoritative for the editor exam policy.
    const eligibility=studioSubmissionAllowed(task,chosen.student.section);
    confirmButton.disabled=!eligibility.allowed;
    notice(eligibility.allowed
      ?"Ready to submit. Your saved project becomes a frozen revision; future edits do not change it."
      :eligibility.reason);
  }
  choose.addEventListener("change",syncExamChoice);
  window.addEventListener("adminerva:studio-variant-ready",()=>{if(dialog.open&&!busy&&!loadingChoices)syncExamChoice();});
  button.addEventListener("click",async()=>{
    if(busy||loadingChoices||dialog.open)return;
    const current=activeBinding();
    if(!current||current.policyPending)return alert("Open a verified project before submitting.");
    dialogProjectId=current.projectId;
    if(!window.adminervaStudioSubmissionState)return alert("The project editor is still initializing.");
    loadingChoices=true;button.disabled=true;dialog.showModal();
    confirmButton.disabled=true;
    try{window.adminervaStudioSubmissionState();await load();}
    catch(error){submissionFailed=true;choices.clear();choose.replaceChildren();notice(error?.message||"Assignments could not load. Close and retry.");}
    finally{loadingChoices=false;button.disabled=false;syncExamChoice();}
  });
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
    const fileCount=Object.keys(captured.state?.files||{}).length;
    if(!confirm("Submit \""+captured.project.title+"\" as a frozen "+fileCount+
      "-file school project for \""+task.title+"\"? Future edits will not change this submitted version."))return null;
    notice("Confirming the latest project files in school cloud storage…");
    // The submission callable otherwise advances a separate revision marker
    // while Code Studio still has an older autosave revision queued. Flush the
    // canonical project save first so both paths agree on the cloud revision.
    const confirmed=await window.adminervaFlushStudioSubmission?.(captured.project.id);
    if(!confirmed)throw Error("School cloud saving is not ready. Keep your project open and retry.");
    if(confirmed.project.id!==captured.project.id)
      throw Error("The active project changed. Reopen this assignment before submitting.");
    notice("Freezing the school-confirmed project revision for assessment…");
    const receipt=await submitV4StudioProject({taskId:task.taskId,
      project:confirmed.project,state:confirmed.state});
    document.dispatchEvent(new CustomEvent("adminerva:studio-submitted",{detail:{
      assessmentId:task.taskId,taskId:task.taskId,version:receipt.version,schoolId:chosen.school.schoolId
    }}));
    return receipt;
  }
  async function submitLegacy(chosen,captured,uid){
    const {student,assessment}=chosen;
    const owner=captured.project?.assessment;
    if(owner?.assessmentId&&owner.assessmentId!==assessment.id)
      throw Error("This Studio project belongs to another assessment. Open the assigned project from My Assessments.");
    if(assessment.practicalExam&&linkedAssessmentId()!==assessment.id)
      throw Error("Open this practical exam from My Assessments before working on it.");
    if(assessment.personalizedTask?.enabled===true&&linkedAssessmentId()!==assessment.id)
      throw Error("Open this personalized task from My Assessments before submitting.");
    if(assessment.personalizedTask?.enabled===true&&
      window.adminervaStudioAssessmentVariant?.assessmentId!==assessment.id)
      throw Error("Your personalized task is still loading. Wait for the task panel before submitting.");
    const eligibility=studioSubmissionAllowed(assessment,student.section);
    if(!eligibility.allowed)throw Error(eligibility.reason);
    const sourceDigest=await studioSourceDigest(captured.state);
    const snapshot=snapshotStudioProject(captured.project,captured.state,{sourceDigest});
    const hash=await studioDigest(snapshot.json);
    if(!confirm("Submit \""+captured.project.title+"\" as a frozen "+snapshot.fileCount+"-file project for \""+
      assessment.title+"\"? Future edits will not change this submitted revision."))return null;
    const evidenceId=studioEvidenceId(student.id,assessment.id);
    const headRef=doc(db,"studio_submissions",evidenceId);
    if(assessment.personalizedTask?.enabled===true){
      const prior=await getDocFromServer(headRef);
      if(prior.exists()&&prior.data().status==="submitted"){
        if(assessment.practicalExam===true||assessment.manualOpenRequired===true)
          throw Error("Your teacher must reopen this practical examination before a new submission.");
        const assigned=window.adminervaStudioAssessmentVariant;
        if(auth.currentUser?.uid!==uid)throw Error("Account changed. No new submission was committed.");
        const resubmit=httpsCallable(getFunctions(app,"asia-southeast1"),"studioAssessmentVariant");
        notice("Freezing the next revision with your original personalized task…");
        const receipt=(await resubmit({action:"resubmit",assessmentId:assessment.id,studentId:student.id,
          expectedRevision:prior.data().revision,variantId:assigned?.variantId||"",
          projectId:captured.project.id,projectTitle:captured.project.title,
          snapshotHash:hash,snapshotJson:snapshot.json})).data;
        if(!receipt||!Number.isInteger(receipt.version)||receipt.version!==prior.data().revision+1)
          throw Error("The submission receipt could not be verified. Reopen the form to check its status.");
        document.dispatchEvent(new CustomEvent("adminerva:studio-submitted",{detail:{
          assessmentId:assessment.id,studentId:student.id,revision:receipt.version
        }}));
        return receipt;
      }
    }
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
      if(head.exists()&&head.data().snapshotHash===hash)
        throw Error("This exact project revision was already submitted. Make changes before submitting again.");
      const next=head.exists()?head.data().revision+1:1;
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
      return next;
    });
    document.dispatchEvent(new CustomEvent("adminerva:studio-submitted",{detail:{
      assessmentId:assessment.id,studentId:student.id,revision
    }}));
    return {version:revision,status:"submitted",legacy:true};
  }
  confirmButton.addEventListener("click",async()=>{
    if(busy||loadingChoices||submissionFailed||submissionComplete||auth.currentUser?.uid!==openedUser)return;
    if(activeBinding()?.projectId!==dialogProjectId||activeBinding()?.policyPending)return notice("The active project changed. Close and reopen submission.");
    const chosen=choices.get(choose.value),uid=auth.currentUser?.uid;
    if(!chosen||!uid)return notice("Choose an available assessment first.");
    let captured;
    try{captured=window.adminervaStudioSubmissionState();
      if(captured.project.id!==dialogProjectId)throw Error("The active project changed. Close and reopen submission.");}
    catch(error){return notice(error.message);}
    if(chosen.mode==="v4"&&!v4Allowed(chosen))return notice("This assessment is not available for submission.");
    busy=true;confirmButton.disabled=true;choose.disabled=true;
    const loading=window.beginLoading?.("Submitting assessment project…")||(()=>{});
    try{
      const receipt=chosen.mode==="v4"?await submitV4(chosen,captured):await submitLegacy(chosen,captured,uid);
      if(!receipt||auth.currentUser?.uid!==uid)return;
      if(chosen.mode==="v4"){
        chosen.status={...chosen.status,submitted:true,status:"submitted",version:receipt.version,canResubmit:false};
        try{chosen.status=await getV4StudioSubmissionStatus(chosen.task.taskId);}catch{/* Reopen the form to verify status. */}
      }
      submissionComplete=true;
      notice(chosen.mode==="v4"?
        (receipt.alreadyExisted?"This school project revision was already submitted. No duplicate was created. Close this form when ready.":
          "School submission version "+receipt.version+" confirmed. Your working project remains editable. Close this form when ready."):
        "Revision "+receipt.version+" was submitted successfully. Your working project remains editable. Close this form when ready.");
    }catch(error){
      submissionFailed=true;
      notice("Submission not confirmed: "+String(error?.message||"Submission failed")+
        ". Check the project save status, then close and reopen this form to verify the current assessment status before retrying.");
    }finally{
      busy=false;confirmButton.disabled=false;
      const linkedId=linkedAssessmentId();
      choose.disabled=Boolean(linkedId);
      loading();syncExamChoice();
    }
  });
  onAuthStateChanged(auth,user=>{
    if(dialog.open&&openedUser&&openedUser!==user?.uid){
      choices.clear();choose.replaceChildren();confirmButton.disabled=true;
      notice("Account changed. Close and reopen the submission form.");
    }
  });
}
