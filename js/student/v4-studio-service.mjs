/**
 * Progressive V4 bridge for the existing Adminerva Studio.
 * The legacy UI remains usable until school callables are deployed; once an
 * active verified school membership is available, the same editor syncs to
 * the school namespace and can submit frozen school project revisions.
 */
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

const functions=getFunctions(app,"asia-southeast1");
const projectsApi=httpsCallable(functions,"schoolStudioProjects");
const submissionsApi=httpsCallable(functions,"schoolStudioSubmissions");
const variantApi=httpsCallable(functions,"schoolStudioAssessmentVariant");
const assessmentsApi=httpsCallable(functions,"schoolAssessments");
const host=document.getElementById("studioSchoolSwitcher");
const status=document.getElementById("studioSchoolStatus");
let picker=null,loadPromise=null,activeSchool=null,lastError="",syncTimer=null,queued=null,syncing=Promise.resolve(),schoolRetryPromise=null;
let loadedSchoolId=null,waitingForSchool=false,openProjectId="",syncActive=false;

function setStatus(message,tone="info"){
  if(!status)return;
  status.textContent=message||"";
  status.dataset.tone=tone;
  status.classList.toggle("hidden",!message);
}
function revisionKey(uid,schoolId,projectId){
  return "Adminerva_V4_Project_Revision_"+uid+"_"+schoolId+"_"+projectId;
}
function getRevision(uid,schoolId,projectId){
  try{
    const value=Number(localStorage.getItem(revisionKey(uid,schoolId,projectId)));
    return Number.isInteger(value)&&value>0?value:null;
  }catch{return null;}
}
function setRevision(uid,schoolId,projectId,revision){
  try{localStorage.setItem(revisionKey(uid,schoolId,projectId),String(revision));}catch{}
}
function projectPayload(project,state){
  if(!project?.id||!project?.title||!state?.files)throw Error("Open and save a named Studio project first.");
  const files=Object.keys(state.files).sort((a,b)=>a.localeCompare(b)).map(path=>({path,content:String(state.files[path]??"")}));
  return {
    projectId:project.id,
    title:project.title,
    language:state.lang||project.lang||"text",
    files,
    artifacts:{
      database:project.database||{tables:{},history:[]},
      design:project.design||{},
      config:project.config||{},
      evidence:project.evidence||{events:[],runs:[]},
      workspace:{template:project.template||"",fileOrder:state.fileOrder||[],folders:state.folders||[],projectOrder:state.projectOrder||[],activeFilename:state.activeFilename||""},
      ...(project.assessment?{assessment:project.assessment}:{})
    }
  };
}
function canonicalJson(value){
  function normalize(node){
    if(node===null||typeof node==="string"||typeof node==="boolean")return node;
    if(typeof node==="number"){
      if(!Number.isFinite(node))throw Error("Project data contains a non-finite number.");
      return Object.is(node,-0)?0:node;
    }
    if(Array.isArray(node))return node.map(normalize);
    if(node&&typeof node==="object"){
      const result={};
      for(const key of Object.keys(node).sort())result[key]=normalize(node[key]);
      return result;
    }
    throw Error("Project data contains an unsupported value.");
  }
  return JSON.stringify(normalize(value));
}
async function digestPayload(payload){
  const data=canonicalJson({files:payload.files,artifacts:payload.artifacts});
  const bytes=new TextEncoder().encode(data);
  if(!crypto?.subtle)throw Error("Secure project verification is unavailable in this browser.");
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
function callableMessage(error,fallback){
  const message=String(error?.message||"").replace(/^Firebase:\s*/,"").replace(/\s*\(functions\/[^)]+\)\.?$/,"").trim();
  return message||fallback;
}
async function init(){
  if(loadPromise)return loadPromise;
  loadPromise=(async()=>{
    await auth.authStateReady();
    if(!auth.currentUser){activeSchool=null;return null;}
    picker=createTenantSchoolPicker({
      host:host||document.createElement("div"),
      status:null,
      onBeforeChange:async()=>{
        if(openProjectId)
          throw Error("Return to the Studio project home before switching schools.");
        if(queued||syncTimer||syncActive)
          throw Error("Finish the current Studio save before switching schools.");
      },
      onReady:scope=>{
        const next=scope.current,nextId=next?.schoolId||null,previous=loadedSchoolId;
        activeSchool=next;
        if(nextId&&(waitingForSchool||(previous&&previous!==nextId))){
          waitingForSchool=false;loadedSchoolId=nextId;
          setStatus("Switching verified school Studio workspace…");
          location.reload();
          return;
        }
        waitingForSchool=false;loadedSchoolId=nextId;
        if(activeSchool)setStatus("School project sync ready · "+activeSchool.schoolId);
      }
    });
    try{
      const state=await picker.load();
      activeSchool=picker.scope.current;
      if(state?.state==="choose_school"){
        waitingForSchool=true;
        setStatus("Choose your active school before school project synchronization.","attention");
        return null;
      }
      if(!activeSchool){
        setStatus(state?.state==="no_school"?"No verified school membership for Studio sync.":"School project sync is not active.","muted");
        return null;
      }
      return activeSchool;
    }catch(error){
      lastError=callableMessage(error,"School project sync unavailable.");
      activeSchool=null;
      setStatus("Using existing Studio storage · school sync unavailable.","muted");
      return null;
    }
  })();
  return loadPromise;
}
export async function currentV4StudioSchool(){
  await init();
  return activeSchool;
}
// An initial tenantSchools outage must not strand Studio in its cached
// "no school" state for the remainder of the browser session. Reuse the
// canonical picker; never accept a client-supplied school or bypass its lease.
export async function retryV4StudioSchool(){
  await init();
  if(activeSchool||!picker||!auth.currentUser)return activeSchool;
  if(schoolRetryPromise)return schoolRetryPromise;
  schoolRetryPromise=(async()=>{
    try{
      const state=await picker.load();
      const verified=picker.scope.current;
      activeSchool=verified?.uid===auth.currentUser?.uid?verified:null;
      if(!activeSchool){
        setStatus(state?.state==="choose_school"?
          "Choose your verified school to resume saving.":
          "School access is not verified. Keep this tab open and retry Save after reconnecting.","error");
      }
      return activeSchool;
    }catch(error){
      lastError=callableMessage(error,"School verification unavailable.");
      activeSchool=null;
      setStatus("School verification unavailable. Your device draft is retained; retry Save after reconnecting.","error");
      return null;
    }
  })();
  try{return await schoolRetryPromise;}
  finally{schoolRetryPromise=null;}
}
// Only known revision preconditions permit the read-only checksum recovery.
function isStudioRevisionRecovery(error){
  if(!String(error?.code||"").endsWith("failed-precondition"))return false;
  const reason=error?.details?.diagnosticReason;
  if(reason)return ["STUDIO_REVISION_REQUIRED","STUDIO_REVISION_CONFLICT"].includes(reason);
  const message=callableMessage(error,"");
  return ["This project already exists in school storage. Reload its school revision before saving.","Project changed in school storage. Reload before overwriting it."].includes(message);
}
async function scopedCall(api,action,details={},parentOperationId="",expectedScope=null){
  await init();
  if(!picker?.scope.current)return null;
  const lease=picker.scope.lease();
  if(expectedScope&&(expectedScope.schoolId!==lease.schoolId||expectedScope.uid!==auth.currentUser?.uid))
    throw Error("The verified submission account or school changed. Reopen the assignment.");
  // Only fixed, known write callables; no request fields or project data enter diagnostics.
  const processName=api===projectsApi&&["sync","archive","restore"].includes(action)||api===projectsApi&&action==="get"&&parentOperationId?"studio_api_"+action:
    api===submissionsApi&&action==="submit"?"studio_api_submit":api===variantApi&&action==="assign"?"studio_api_variant_assign":"";
  let finishDiagnostic;
  try{if(processName)finishDiagnostic=globalThis.AdminervaDiagnostic?.beginProcess?.(processName,{parentOperationId});}catch{}
  const reportDiagnostic=(ok,error)=>{try{finishDiagnostic?.(ok,error?.code||"unavailable",error?.details?.diagnosticReason);}catch{}};
  try{
    const result=(await api({schoolId:lease.schoolId,action,...details,...(finishDiagnostic?.correlation?{_diagnostic:finishDiagnostic.correlation}:{})})).data;
    picker.scope.assertLease(lease);
    reportDiagnostic(true);
    return result;
  }catch(error){
    reportDiagnostic(false,error);
    document.dispatchEvent(new CustomEvent("adminerva:diagnostic-event",{detail:{
      action:"api_failed",module:"studio",errorCode:String(error?.code||"unavailable"),reasonCode:error?.details?.diagnosticReason
    }}));
    throw error;
  }
}
export async function syncV4StudioProject(project,state,{quiet=false,expectedRevision:baseRevision=undefined,closingSaveSessionEpoch=0,diagnosticParentOperationId=""}={}){
  await init();
  if(!activeSchool||!auth.currentUser)return null;
  const payload=projectPayload(project,state);
  const uid=auth.currentUser.uid,schoolId=activeSchool.schoolId;
  let expectedRevision=baseRevision===undefined?getRevision(uid,schoolId,payload.projectId):baseRevision;
  try{
    let result;
    try{
      result=await scopedCall(projectsApi,"sync",{...payload,expectedRevision,closingSaveSessionEpoch},diagnosticParentOperationId);
    }catch(error){
      // A fresh browser may not know a project already exists. Adopt its
      // server revision only if the complete checksum matches; never overwrite.
      if(closingSaveSessionEpoch||!isStudioRevisionRecovery(error))throw error;
      let finishRecovery;
      try{finishRecovery=globalThis.AdminervaDiagnostic?.beginProcess?.("studio_revision_recovery",{parentOperationId:diagnosticParentOperationId});}catch{}
      let recovery="lookup_failed";
      try{
        const existing=await scopedCall(projectsApi,"get",{projectId:payload.projectId},finishRecovery?.correlation?.operationId||diagnosticParentOperationId);
        if(!existing)throw error;
        const localDigest=await digestPayload(payload);
        if(existing.contentDigest!==localDigest||existing.title!==payload.title||existing.language!==payload.language){
          recovery="mismatch";
          throw Error("This project has a different school-saved revision. Export your current work, then reload the school copy before overwriting it.");
        }
        expectedRevision=existing.revision;
        setRevision(uid,schoolId,payload.projectId,existing.revision);
        result={projectId:payload.projectId,revision:existing.revision,
          contentDigest:existing.contentDigest,created:false,unchanged:true};
        recovery="matched";
      }finally{
        try{finishRecovery?.(recovery==="matched","failed-precondition",error?.details?.diagnosticReason,{recovery});}catch{}
      }
    }
    if(closingSaveSessionEpoch&&!result.examFinalized)
      throw Error("The final exam checkpoint did not receive a server confirmation.");
    setRevision(uid,schoolId,payload.projectId,result.revision);
    if(!quiet)setStatus("Saved to "+schoolId+" · revision "+result.revision);
    document.dispatchEvent(new CustomEvent("adminerva:v4-project-synced",{detail:{
      schoolId,projectId:payload.projectId,revision:result.revision,contentDigest:result.contentDigest
    }}));
    return {...result,schoolId};
  }catch(error){
    lastError=callableMessage(error,"School project save failed.");
    setStatus(lastError,"error");
    throw error;
  }
}
export function queueV4StudioProjectSync(project,state){
  queued={project:structuredClone(project),state:structuredClone(state)};
  clearTimeout(syncTimer);
  syncTimer=setTimeout(()=>{
    syncTimer=null;
    const next=queued;queued=null;
    if(!next)return;
    syncing=syncing.catch(()=>{}).then(async()=>{
      syncActive=true;
      try{return await syncV4StudioProject(next.project,next.state,{quiet:true});}
      finally{syncActive=false;}
    }).catch(error=>console.warn("V4 Studio sync skipped:",callableMessage(error,"save conflict")));
  },2200);
}
export async function listArchivedV4StudioProjects(){
  const result=await scopedCall(projectsApi,"list_archived");
  return result?result.projects||[]:null;
}
export async function restoreV4StudioProject(projectId,expectedRevision){
  await init();
  if(!activeSchool||!auth.currentUser)return null;
  if(!Number.isInteger(expectedRevision)||expectedRevision<1)
    throw Error("The archived school project revision is required.");
  const result=await scopedCall(projectsApi,"restore",{projectId,expectedRevision});
  setRevision(auth.currentUser.uid,activeSchool.schoolId,projectId,result.revision);
  return result;
}
export async function listV4StudioProjects(){
  const result=await scopedCall(projectsApi,"list");
  return result?result.projects||[]:null;
}
export async function loadV4StudioProject(projectId,{rememberRevision=true}={}){
  const result=await scopedCall(projectsApi,"get",{projectId});
  if(rememberRevision&&result&&auth.currentUser&&picker?.scope.current)
    setRevision(auth.currentUser.uid,picker.scope.current.schoolId,projectId,result.revision);
  return result;
}
export function rememberV4StudioRevision(projectId,revision){
  if(auth.currentUser&&activeSchool&&Number.isInteger(revision)&&revision>0)
    setRevision(auth.currentUser.uid,activeSchool.schoolId,projectId,revision);
}
export async function archiveV4StudioProject(projectId){
  await init();
  if(!activeSchool||!auth.currentUser)return null;
  let revision=getRevision(auth.currentUser.uid,activeSchool.schoolId,projectId);
  if(!revision){
    const current=await scopedCall(projectsApi,"get",{projectId});
    if(!current)return null;
    revision=current.revision;
    setRevision(auth.currentUser.uid,activeSchool.schoolId,projectId,revision);
  }
  const result=await scopedCall(projectsApi,"archive",{projectId,expectedRevision:revision});
  setRevision(auth.currentUser.uid,activeSchool.schoolId,projectId,result.revision);
  return result;
}
export async function getV4StudioExamSession(taskId){
  return scopedCall(assessmentsApi,"exam_session",{taskId});
}
export async function listV4StudioAssignments(taskId=""){
  if(taskId){
    const result=await scopedCall(assessmentsApi,"student_task",{taskId});
    if(!result||result.taskId!==taskId||!Object.hasOwn(result,"assignment")||
       (result.assignment&&result.assignment.taskId!==taskId))
      throw Error("The exact school assessment could not be verified.");
    return result.assignment?[result.assignment]:[];
  }
  const result=await scopedCall(assessmentsApi,"list_student");
  return result?result.assignments||[]:null;
}
export async function findV4StudioAssessmentProjects(taskId,offeringId){
  const result=await scopedCall(projectsApi,"find_assessment",{taskId,offeringId});
  if(!result||result.taskId!==taskId||result.offeringId!==offeringId||
     !Array.isArray(result.projects))
    throw Error("The school could not verify your previous assessment projects. No replacement was created.");
  return result.projects;
}
export async function getV4StudioSubmissionStatus(taskId){
  return scopedCall(submissionsApi,"my_status",{taskId});
}
export async function getV4StudioSubmittedRecovery(taskId){
  return scopedCall(submissionsApi,"my_snapshot",{taskId});
}
export async function getV4StudioPersonalizedTask(taskId){
  const tasks=await listV4StudioAssignments(taskId);
  const task=Array.isArray(tasks)?tasks.find(item=>item.taskId===taskId):null;
  if(!task)return null;
  if(task.personalizedTask?.enabled!==true)return {personalized:false,taskId};
  const result=await scopedCall(variantApi,"assign",{taskId});
  return result?{...result,assessmentId:taskId,canonicalV4:true}:null;
}
export async function getV4StudioSubmissionReceipt({schoolId,taskId,projectId,projectRevision,version,uid}){
  return scopedCall(submissionsApi,"my_receipt",{taskId,projectId,projectRevision,version},"",{schoolId,uid});
}
export async function submitV4StudioProject({task,saved,uid,expectedVersion}){
  if(!task?.taskId||!saved?.projectId||!saved.schoolId||
     !Number.isInteger(saved.revision)||saved.revision<1)
    throw Error("The exact school project revision is not confirmed.");
  const taskId=task.taskId;
  if(task.manualOpenRequired===true&&task.manualAccessState!=="open")
    throw Error("This section's Studio exam session is not open. Ask your teacher when the next class session begins.");
  let variantId="",variantAttempt=null;
  if(task.personalizedTask?.enabled===true){
    const assigned=window.adminervaStudioAssessmentVariant;
    if(!assigned||assigned.assessmentId!==taskId||assigned.canonicalV4!==true||
       !assigned.variantId||!Number.isInteger(Number(assigned.attempt)))
      throw Error("Your personalized task is still loading. Reopen this assignment before submitting.");
    variantId=String(assigned.variantId);variantAttempt=Number(assigned.attempt);
  }
  // The editor already flushed this precise revision. The server checks the
  // revision and authoritative assessment policy transactionally on submit.
  return scopedCall(submissionsApi,"submit",{
    taskId,projectId:saved.projectId,projectRevision:saved.revision,
    variantId,variantAttempt,expectedVersion
  },"",{schoolId:saved.schoolId,uid});
}
export function v4StudioBridgeState(){
  return {school:activeSchool,lastError,available:Boolean(activeSchool)};
}
window.addEventListener("adminerva:studio-ready",event=>{
  openProjectId=String(event.detail?.projectId||"");
});
window.addEventListener("adminerva:studio-home",()=>{openProjectId="";});
window.addEventListener("adminerva:school-ready",event=>{
  if(!picker)return;
  const scoped=picker.scope.current;
  if(scoped?.schoolId===event.detail?.schoolId){
    activeSchool=scoped;
    setStatus("School project sync ready · "+scoped.schoolId);
  }
});
