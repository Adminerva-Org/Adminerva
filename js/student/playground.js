/** Isolated code editing, execution, persistence and practice handoffs. */
import { app, db, auth } from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {playgroundWorkspaceKey,playgroundLanguageKey,playgroundUndoKey,validPlaygroundState,readPlaygroundDraft,PLAYGROUND_LANGUAGES} from "./playground-storage.mjs?v=1.3.10";
import {readPracticeTransfer,practiceBridgeKey,recordPracticeRun,practiceReturnUrl} from "./practice-playground-bridge.mjs?v=1.3.0";
import {projectPath,parentFolders,bundleWebProject} from "./playground-project.mjs?v=1.3.0";
import {createProjectStudio} from "./project-studio.mjs?v=20261208-offline-recovery1";
import {formatJavaSource} from "./studio-formatter.mjs?v=1.0.0";
import {currentV4StudioSchool,retryV4StudioSchool,listV4StudioAssignments,getV4StudioExamSession,v4StudioBridgeState} from "./v4-studio-service.mjs?v=20261204-receipt-1";
import {chooseCompilerEntry} from "./playground-entry.mjs?v=2.1.3";
import {createExamNoticeView} from "./exam-notice-view.mjs?v=20261215-companion-session3";
import {createCodeProject,saveCodeProject} from "./code-projects.mjs?v=2.1.0";
import {installStudioRuntime} from "./studio-runtime-integration.mjs?v=20261123-java-diagnostics-1";
import {CheerpjStudioClient,CHEERPJ_STUDIO_RUNNER_URL,validateCheerpjRunnerUrl} from "./cheerpj-studio-client.mjs?v=4";
import {ordinaryJavaAccess,preferredJavaRoute,createJavaCloudCircuit,javaCloudFailure} from "./studio-java-routing.mjs?v=7";
import {terminalHistoryLines,echoBatchInputs,echoLiveInput} from "./studio-terminal-echo.mjs?v=1";
import {
  collection,
  addDoc,
  getDoc,
  getDocFromServer,
  doc,
  query,
  where,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

// ==========================================
// 1. CONFIGURATION & STATE
// ==========================================
const languageConfig = {
  java: {
    monaco: "java",
    judge0Id: 62,
    defaultFile: "Main.java",
    defaultCode:
      'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello, Adminerva!");\n    }\n}',
  },
  python: {
    monaco: "python",
    judge0Id: 71,
    defaultFile: "main.py",
    defaultCode: 'print("Hello, Adminerva!")',
  },
  web: {
    monaco: "html",
    judge0Id: null,
    defaultFile: "index.html",
    defaultCode:
      '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <style>\n    body { background-color: #0f172a; color: #22d3ee; font-family: sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; }\n  </style>\n</head>\n<body>\n  <h1>Hello, Adminerva Web!</h1>\n</body>\n</html>',
  },
  csharp: {
    monaco: "csharp",
    judge0Id: 51,
    defaultFile: "Program.cs",
    defaultCode:
      'using System;\n\nclass Program {\n    static void Main() {\n        Console.WriteLine("Hello, Adminerva!");\n    }\n}',
  },
  cpp: {
    monaco: "cpp",
    judge0Id: 54,
    defaultFile: "main.cpp",
    defaultCode:
      '#include <iostream>\n\nint main() {\n    std::cout << "Hello, Adminerva!" << std::endl;\n    return 0;\n}',
  },
  dart: {
    monaco: "dart",
    judge0Id: 64,
    defaultFile: "main.dart",
    defaultCode: "void main() {\n  print('Hello, Adminerva!');\n}",
  },
};

let editorInstance = null;
let currentLang = "java";
let workspaceFiles = {};
let fileOrder = [];
let activeFilename = "";
let draggedTabIndex = -1;
let practiceMode = false;
let practiceTransfer = null;
const guestMode=document.body.dataset.playgroundAccess==="guest";
let workspaceFolders=[],projectOrder=[],selectedProjectPath="",selectedProjectFolder=false,explorerDrag=null;
let executionController=null,executionSequence=0;
// Prefer the same-provider relay only after a direct browser transport failure.
// Never carry this preference across logins or automatically replay a POST.
let compilerRelayOwner=null;
const studioCompilerRelay=httpsCallable(getFunctions(app,'asia-southeast1'),'schoolStudioCompilerRelay',{timeout:44000});
let cheerpjClient=null;
let preparedJavaClient=null,preparedJavaTimer=null;
function discardPreparedJava(){clearTimeout(preparedJavaTimer);preparedJavaTimer=null;preparedJavaClient?.dispose();preparedJavaClient=null;}
function canPrepareJava(){return !guestMode&&!examPolicyPending&&!examSessionClosing&&!examMonitorPaused&&(isLiveBrowserJava()||browserFallbackReady())&&!activeAssessmentId()&&!studioRuntimeIntegration?.locked?.()&&!executionController&&!document.getElementById('studioShell')?.classList.contains('hidden')&&document.visibilityState==='visible';}
function scheduleJavaPreparation(){
  clearTimeout(preparedJavaTimer);preparedJavaTimer=null;
  if(!canPrepareJava()){discardPreparedJava();return;}
  if(cheerpjClient||preparedJavaClient?.frame)return;
  // Defer work until the editor has painted. Never transfer code during preparation.
  preparedJavaTimer=setTimeout(()=>{
    if(!canPrepareJava()||cheerpjClient||preparedJavaClient?.frame)return;
    try{const client=new CheerpjStudioClient({onEvent:event=>{if(preparedJavaClient===client&&event.type==='error'){preparedJavaClient=null;}else if(preparedJavaClient===client&&event.type==='prepared'){updateStudioTerminalStatus('ready','Browser Java prepared');}}});preparedJavaClient=client;client.prepare();}catch{discardPreparedJava();}
  },1200);
}
window.addEventListener('pagehide',discardPreparedJava);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible')discardPreparedJava();else scheduleJavaPreparation();});
// Judge0 replays use a fresh process; preserve each previous stdout prefix
// so the terminal can position supplied values at their original prompt.
let batchWaitingStdout='';
let batchInputAnchors=[];
const CHEERPJ_STUDIO_ENABLED=Boolean(validateCheerpjRunnerUrl(CHEERPJ_STUDIO_RUNNER_URL));
// Execution availability is independent of school membership and cloud storage.
let javaEngine="auto",browserTerminalSession=false,javaRoutePending=false;
const javaCloudCircuit=createJavaCloudCircuit();
const browserAutoEligible=()=>javaEngine==="auto"&&currentLang==="java"&&!isJavaDesktopMode()&&currentBrowserJavaAccess().enabled;
const browserFallbackReady=()=>browserAutoEligible()&&javaCloudCircuit.unavailable();
let loadedOwnerUid=null;
let projectStudio=null;
let zipImportEpoch=0,zipExportEpoch=0,zipExportPolicyKey=null;
let studioRuntimeIntegration=null;
const STUDIO_EDITOR_FONT_KEY="Adminerva_Studio_Editor_Font_Size_v1";
const STUDIO_EDITOR_BASE_FONT=14;
const STUDIO_EDITOR_FONT_MIN=12;
const STUDIO_EDITOR_FONT_MAX=26;
function readStudioEditorFontSize(){
  try{
    const size=Number(localStorage.getItem(STUDIO_EDITOR_FONT_KEY));
    return Number.isFinite(size)&&size>=STUDIO_EDITOR_FONT_MIN&&size<=STUDIO_EDITOR_FONT_MAX?size:STUDIO_EDITOR_BASE_FONT;
  }catch{return STUDIO_EDITOR_BASE_FONT;}
}
function setStudioEditorFontSize(size){
  if(!editorInstance)return;
  const next=Math.max(STUDIO_EDITOR_FONT_MIN,Math.min(STUDIO_EDITOR_FONT_MAX,Math.round(size)));
  editorInstance.updateOptions({fontSize:next});
  try{localStorage.setItem(STUDIO_EDITOR_FONT_KEY,String(next));}catch{}
  syncStudioEditorZoomLabel();
}
function syncStudioEditorZoomLabel(){
  const size=editorInstance?.getOption(monaco.editor.EditorOption.fontSize)||STUDIO_EDITOR_BASE_FONT;
  const label=document.getElementById('studioZoomLabel');
  if(label)label.textContent=Math.round(size/STUDIO_EDITOR_BASE_FONT*100)+'%';
  const zoomOut=document.getElementById('studioZoomOut'),zoomIn=document.getElementById('studioZoomIn');
  if(zoomOut)zoomOut.disabled=size<=STUDIO_EDITOR_FONT_MIN;
  if(zoomIn)zoomIn.disabled=size>=STUDIO_EDITOR_FONT_MAX;
}
function moveStudioEditorCursor(command){
  if(!editorInstance||!editorInstance.getModel())return;
  const commands={left:'cursorLeft',right:'cursorRight',up:'cursorUp',down:'cursorDown'};
  editorInstance.focus();
  if(commands[command])editorInstance.trigger('studio-mobile',commands[command],null);
  else if(command==='tab')editorInstance.trigger('studio-mobile','type',{text:'\t'});
  else if(command==='undo'||command==='redo')editorInstance.trigger('studio-mobile',command,null);
  editorInstance.revealPositionInCenterIfOutsideViewport(editorInstance.getPosition());
}

const STUDIO_PREFS_KEY='Adminerva_Studio_Preferences_v1';
function loadStudioPreferences(){
  const defaults={cursorFollow:true,wordWrap:false,autoTerminal:true};
  try{
    const stored=JSON.parse(localStorage.getItem(STUDIO_PREFS_KEY)||'{}');
    for(const key of Object.keys(defaults))if(typeof stored?.[key]==='boolean')defaults[key]=stored[key];
  }catch{}
  return defaults;
}
const studioPreferences=loadStudioPreferences();
function applyStudioPreferences(){
  editorInstance?.updateOptions({
    wordWrap:studioPreferences.wordWrap?'on':'off',
    cursorSurroundingLines:studioPreferences.cursorFollow?3:0
  });
}
function revealStudioCursor(){
  if(!editorInstance||!studioPreferences.cursorFollow)return;
  if(document.getElementById('editorPane')?.offsetParent===null)return;
  const position=editorInstance.getPosition();
  if(position)editorInstance.revealPositionInCenterIfOutsideViewport(position);
}
function initializeStudioPreferences(){
  applyStudioPreferences();
  editorInstance?.onDidChangeCursorPosition(event=>{
    if(!studioPreferences.cursorFollow||event.source==='mouse')return;
    requestAnimationFrame(revealStudioCursor);
  });
  editorInstance?.onDidChangeModelContent(()=>{
    if(studioPreferences.cursorFollow)requestAnimationFrame(revealStudioCursor);
  });
  let lastHeight=window.visualViewport?.height;
  window.visualViewport?.addEventListener('resize',()=>{
    const height=window.visualViewport?.height;
    if(height===lastHeight)return;
    lastHeight=height;
    if(!window.matchMedia('(max-width:767px)').matches)return;
    requestAnimationFrame(()=>{
      editorInstance?.layout();
      revealStudioCursor();
    });
  });
  const dialog=document.getElementById('studioPreferencesDialog');
  if(!dialog)return;
  const fields={cursorFollow:'studioPrefCursorFollow',wordWrap:'studioPrefWordWrap',autoTerminal:'studioPrefAutoTerminal'};
  for(const [key,id] of Object.entries(fields)){
    const checkbox=document.getElementById(id);
    if(!checkbox)continue;
    checkbox.checked=studioPreferences[key];
    checkbox.addEventListener('change',()=>{
      studioPreferences[key]=checkbox.checked;
      try{localStorage.setItem(STUDIO_PREFS_KEY,JSON.stringify(studioPreferences));}catch{}
      applyStudioPreferences();
      if(key==='cursorFollow')revealStudioCursor();
    });
  }
  const open=()=>{if(!dialog.open)dialog.showModal();};
  const close=()=>{if(dialog.open)dialog.close();};
  document.getElementById('studioPreferencesBtn')?.addEventListener('click',open);
  document.getElementById('studioPreferencesClose')?.addEventListener('click',close);
  document.getElementById('studioPreferencesDone')?.addEventListener('click',close);
}

const JAVA_RUN_MODE_KEY="Adminerva_Java_Run_Mode_v1";
let javaRunMode=(()=>{try{return localStorage.getItem(JAVA_RUN_MODE_KEY)==="desktop"?"desktop":"console";}catch{return "console";}})();
let desktopRunSequence=0;

// Browser-only practical exam controls: discourage code transfer without claiming
// proctoring, identity verification or prevention of all cheating methods.
const examLinkId=new URLSearchParams(location.search).get("assessment");
let examPolicyPending=Boolean(examLinkId),examPolicy=null,verifiedLaunchContext=null;
const activeAssessmentId=()=>String(projectStudio?.getActiveProject?.()?.assessment?.assessmentId||"");

// A teacher closes a school Studio exam session, not just its submission form.
// Poll the verified school callable because tenant Firestore documents deliberately
// disallow direct browser reads. Lock the editor before the final save begins.
let watchedExamId="",examSessionTimer=null,examNotificationUnsub=null,examSessionChecking=false,examSessionClosing=false;
let examLastContact=0,examSessionErrorCount=0,examMonitorPaused=false,verifiedBrowserExamSession=null;
let studentExamNoticeView=null;
function clearStudioExamConnectionPause(){
  document.getElementById("studioExamConnectionOverlay")?.remove();
  if(!examSessionClosing)document.getElementById("studioShell")?.removeAttribute("inert");
}
function pauseStudioExamEditing(message="Exam connection lost · editing paused until reconnected"){
  if(!watchedExamId||examSessionClosing)return;
  examMonitorPaused=true;verifiedBrowserExamSession=null;
  studentExamNoticeView?.clear();
  editorInstance?.updateOptions({readOnly:true});
  document.getElementById("studioShell")?.setAttribute("inert","");
  executionSequence++;
  executionController?.abort();
  if(cheerpjClient)stopLiveBrowserJava(true);
  let overlay=document.getElementById("studioExamConnectionOverlay");
  if(!overlay){
    overlay=document.createElement("div");
    overlay.id="studioExamConnectionOverlay";
    overlay.setAttribute("role","alertdialog");
    overlay.setAttribute("aria-modal","true");
    overlay.setAttribute("aria-labelledby","studioExamConnectionHeading");
    overlay.tabIndex=-1;
    overlay.style.cssText="position:fixed;inset:0;z-index:99999;background:#020617ed;"+
      "display:flex;align-items:center;justify-content:center;padding:1.25rem;color:#f8fafc";
    overlay.innerHTML='<section style="width:100%;max-width:490px;background:#0f172a;border:1px solid #475569;border-radius:16px;padding:1.5rem">'+
      '<h2 id="studioExamConnectionHeading" style="font-size:1.35rem;font-weight:800">Exam connection interrupted</h2>'+
      '<p id="studioExamConnectionMessage" role="status" style="margin-top:.8rem;line-height:1.6">Editing and execution are paused until Adminerva verifies that this class session is still open.</p>'+
      '<p style="font-size:.85rem;margin-top:.9rem;color:#cbd5e1">Keep this tab open. Device-only changes are not available from another computer until saved to school cloud storage.</p>'+
      '</section>';
    document.body.append(overlay);
    overlay.focus();
  }
  const label=overlay.querySelector("#studioExamConnectionMessage");
  if(label)label.textContent=message+". Your editor is locked until the server verifies this session is still open.";
  const badge=document.getElementById("autoSaveIndicator");
  if(badge)badge.textContent=message;
}
function stopStudioExamWatcher(){
  watchedExamId="";verifiedBrowserExamSession=null;
  studentExamNoticeView?.clear();
  clearInterval(examSessionTimer);examSessionTimer=null;
  examNotificationUnsub?.();examNotificationUnsub=null;
  examSessionErrorCount=0;examMonitorPaused=false;
  clearStudioExamConnectionPause();
}
function examCloseOverlay(){
  let host=document.getElementById("studioExamClosingOverlay");
  if(host)return host;
  host=document.createElement("div");
  host.id="studioExamClosingOverlay";
  host.setAttribute("role","alertdialog");
  host.setAttribute("aria-modal","true");
  host.setAttribute("aria-labelledby","studioExamClosingHeading");
  host.tabIndex=-1;
  host.style.cssText="position:fixed;inset:0;z-index:100000;background:#020617;"+
    "color:#f8fafc;display:flex;align-items:center;justify-content:center;padding:1.25rem;";
  host.innerHTML='<section style="max-width:490px;width:100%;background:#0f172a;border:1px solid #475569;border-radius:18px;padding:1.5rem;box-shadow:0 24px 90px #0008">'+
    '<p style="font-size:.72rem;font-weight:800;letter-spacing:.15em;color:#67e8f9">ADMINERVA PRACTICAL EXAM</p>'+
    '<h2 id="studioExamClosingHeading" style="font-size:1.5rem;font-weight:800;margin:.65rem 0">Exam closed by your teacher</h2>'+
    '<p id="studioExamClosingMessage" role="status" aria-live="polite" style="line-height:1.65;margin:.5rem 0">Editing has stopped. Saving your last code revision…</p>'+
    '<p id="studioExamClosingNotice" style="font-size:.8rem;color:#cbd5e1;line-height:1.6">Do not close this tab until Adminerva confirms your save.</p>'+
    '<div id="studioExamClosingActions" style="display:flex;flex-wrap:wrap;gap:.7rem;margin-top:1.25rem" hidden>'+
    '<button type="button" id="studioExamRetryFinalSave" style="background:#1d4ed8;border-radius:8px;padding:.65rem 1rem;font-weight:700">Retry final save</button>'+
    '<a href="student-assessments.html" style="background:#334155;border-radius:8px;padding:.65rem 1rem;font-weight:700">Return to assessments</a></div>'+
    '</section>';
  document.body.append(host);
  host.focus();
  return host;
}
async function lockAndCloseStudioExam(taskId,sessionEpoch){
  if(examSessionClosing)return;
  if(projectStudio?.getActiveProject?.()?.assessment?.taskId!==taskId){
    stopStudioExamWatcher();return;
  }
  examSessionClosing=true;verifiedBrowserExamSession=null;
  studentExamNoticeView?.clear();
  document.getElementById("studioExamConnectionOverlay")?.remove();
  clearInterval(examSessionTimer);examSessionTimer=null;
  editorInstance?.updateOptions({readOnly:true});
  const shell=document.getElementById("studioShell");
  shell?.setAttribute("inert","");
  executionSequence++;
  executionController?.abort();
  if(cheerpjClient)stopLiveBrowserJava(true);
  const overlay=examCloseOverlay(),message=overlay.querySelector("#studioExamClosingMessage"),
    notice=overlay.querySelector("#studioExamClosingNotice"),
    actions=overlay.querySelector("#studioExamClosingActions"),
    retry=overlay.querySelector("#studioExamRetryFinalSave"),
    returnLink=overlay.querySelector('a[href="student-assessments.html"]');
  projectStudio?.suspendOrdinaryAssessmentSave?.();
  let captured=persistWorkspace(),deviceCopySaved=captured&&!projectStudio?.hasUnbackedActiveProject?.();
  if(!captured){
    try{
      const fallback=projectStudio?.captureClosingState?.(currentState());
      captured=fallback?.queued===true;
      deviceCopySaved=fallback?.deviceSaved===true;
      if(captured)showSaveStatus("Device storage unavailable · final cloud save pending",true);
    }catch(error){
      console.warn("Could not prepare final in-memory school checkpoint",error);
    }
  }
  returnLink?.addEventListener("click",event=>{
    if(!confirm("Leave the locked exam without a confirmed final school save? Your most recent code may only exist in this browser. If possible, keep this tab open and contact your teacher."))
      event.preventDefault();
  });
  const project=projectStudio?.getActiveProject?.();
  if(!project||project.assessment?.taskId!==taskId){
    message.textContent="The exam is closed. No active assessment project was found to finalize.";
    notice.textContent="Return to My Assessments to review the next session.";
    location.replace("student-assessments.html#"+encodeURIComponent(taskId));return;
  }
  const finalize=async()=>{
    retry.disabled=true;actions.hidden=true;
    message.textContent="Editing is locked. Recording your final project revision in school cloud storage…";
    if(!captured){
      message.textContent="Could not preserve the current editor content on this device.";
      notice.textContent=deviceCopySaved
        ?"Your cloud checkpoint cannot be confirmed. Keep this tab and ask your teacher for assistance."
        :"Your browser could not preserve a device backup or queue the final cloud save. Keep this tab open and ask your teacher for assistance.";
      actions.hidden=false;retry.hidden=true;return;
    }
    try{
      const result=await projectStudio.flushCloudSaves({closingSessionEpoch:sessionEpoch});
      if(!result)throw Error("The school did not confirm the final cloud checkpoint.");
      message.textContent="Your final code revision was saved to the school cloud. Leaving the exam workspace…";
      notice.textContent="Your teacher can review the saved progress. This does not submit or grade the project.";
      location.replace("student-assessments.html?examClosed="+encodeURIComponent(taskId)+
        "&examSession="+encodeURIComponent(sessionEpoch)+"#"+encodeURIComponent(taskId));
    }catch(error){
      console.warn("Final Studio exam checkpoint failed:",error);
      message.textContent="The exam is closed. A final cloud save could not be confirmed.";
      notice.textContent=deviceCopySaved
        ?"Your device draft is retained, but your teacher may not yet see the latest changes. Do not clear this browser. Retry while the closing checkpoint is available."
        :"Your browser could not save a device backup. The code is still held in this open tab, but it is not confirmed in school cloud storage. Keep the tab open and retry immediately.";
      actions.hidden=false;retry.hidden=false;retry.disabled=false;
      retry.focus();
    }
  };
  retry.addEventListener("click",()=>void finalize());
  await finalize();
}
async function checkStudioExamSession(taskId=watchedExamId){
  if(!taskId||examSessionClosing||examSessionChecking)return;
  if(projectStudio?.getActiveProject?.()?.assessment?.taskId!==taskId){
    stopStudioExamWatcher();return;
  }
  examSessionChecking=true;
  try{
    const state=await getV4StudioExamSession(taskId);
    if(!state||state.taskId!==taskId||
       !Number.isSafeInteger(Number(state.sessionEpoch))||!state.manualAccessState)
      throw Error("The verified school exam session status is temporarily unavailable.");
    if(watchedExamId!==taskId||examSessionClosing)return;
    examLastContact=Date.now();examSessionErrorCount=0;
    const openedEpoch=Number(projectStudio?.getActiveProject?.()?.assessment?.sessionEpoch||0);
    // A successful response does not automatically mean the exam is OPEN.
    // Keep the editor frozen until the server verifies the same session epoch.
    if(examMonitorPaused&&navigator.onLine!==false&&state.manualAccessState==="open"&&
       state.published===true&&state.lifecycle==="active"&&
       Number(state.sessionEpoch||0)===openedEpoch){
      examMonitorPaused=false;
      clearStudioExamConnectionPause();
      editorInstance?.updateOptions({readOnly:Boolean(studioRuntimeIntegration?.locked?.())});
    }
    if(Number(state.sessionEpoch||0)!==openedEpoch){
      verifiedBrowserExamSession=null;studentExamNoticeView?.clear();executionSequence++;executionController?.abort();if(cheerpjClient)stopLiveBrowserJava(true);
      // Every editor belongs to exactly one teacher-opened class session.
      // An old tab (including older drafts without an epoch) must never
      // join the next session without reentering through My Assessments.
      examSessionClosing=true;clearInterval(examSessionTimer);examSessionTimer=null;
      document.getElementById("studioExamConnectionOverlay")?.remove();
      editorInstance?.updateOptions({readOnly:true});
      document.getElementById("studioShell")?.setAttribute("inert","");
      projectStudio?.suspendOrdinaryAssessmentSave?.();
      const captured=persistWorkspace()&&!projectStudio?.hasUnbackedActiveProject?.(),overlay=examCloseOverlay();
      overlay.querySelector("#studioExamClosingMessage").textContent=
        "This editor belongs to an earlier class session. The teacher has already opened a newer session.";
      overlay.querySelector("#studioExamClosingNotice").textContent=captured?
        "Your old draft was preserved on this device. Reopen the assessment from My Assessments for the current session.":
        "The old draft could not be preserved. Keep this browser and contact your teacher.";
      overlay.querySelector("#studioExamClosingActions").hidden=false;
      overlay.querySelector("#studioExamRetryFinalSave").hidden=true;
      return;
    }
    if(state?.manualAccessState!=="open"||state.published!==true||state.lifecycle!=="active"){
      verifiedBrowserExamSession=null;
      await lockAndCloseStudioExam(taskId,Number(state.sessionEpoch||0));
    }else{
      const previouslyVerified=verifiedBrowserExamSession?.taskId===taskId&&verifiedBrowserExamSession.epoch===openedEpoch;
      verifiedBrowserExamSession={taskId,epoch:openedEpoch,at:Date.now()};
      studentExamNoticeView?.refreshScope();
      if(!previouslyVerified&&editorInstance)updateOutputView();
    }
  }catch(error){
    if(watchedExamId!==taskId||examSessionClosing)return;
    examSessionErrorCount++;
    if(verifiedBrowserExamSession&&Date.now()-verifiedBrowserExamSession.at>10000){verifiedBrowserExamSession=null;studentExamNoticeView?.clear();if(cheerpjClient)stopLiveBrowserJava(true);}
    // An interrupted network cannot verify that the exam is still open.
    // Freeze input rather than allowing a disconnected student to keep editing.
    if(Date.now()-examLastContact>10000&&examSessionErrorCount>=3)
      pauseStudioExamEditing();
  }finally{examSessionChecking=false;}
}
async function watchStudioExam(taskId){
  if(!taskId||examSessionClosing||watchedExamId===taskId)return;
  if(projectStudio?.getActiveProject?.()?.assessment?.taskId!==taskId)return;
  try{
    let assignments=null;
    try{assignments=await listV4StudioAssignments(taskId);}
    catch(error){console.warn("Studio exam assignment check unavailable; verifying session directly:",error);}
    const task=Array.isArray(assignments)?assignments.find(item=>item.taskId===taskId):null;
    const binding=projectStudio?.getActiveProject?.()?.assessment;
    // A loaded assessment project with an epoch was already opened in a
    // manual session. Keep monitoring when the school list is temporarily
    // unreachable, but never start the manual monitor for ordinary projects.
    if((task&&(task.submissionSource!=="studio"||task.manualOpenRequired!==true))||
       (!task&&Number(binding?.sessionEpoch||0)<1)||
       examSessionClosing||binding?.taskId!==taskId)return;
    watchedExamId=taskId;examLastContact=Date.now();
    clearInterval(examSessionTimer);
    examNotificationUnsub?.();examNotificationUnsub=null;
    const uid=auth.currentUser?.uid;
    if(uid){
      const feed=query(collection(db,"notifications",uid,"items"),where("sourceId","==",taskId));
      examNotificationUnsub=onSnapshot(feed,snapshot=>{
        if(examSessionClosing||watchedExamId!==taskId)return;
        for(const change of snapshot.docChanges()){
          if(change.type!=="added")continue;
          const data=change.doc.data();
          if(data.title!=="Studio exam session closed")continue;
          const epoch=Number(String(data.body||"").match(/^Exam session (\d+) has ended\./)?.[1]||0);
          const openedEpoch=Number(projectStudio?.getActiveProject?.()?.assessment?.sessionEpoch||0);
          if(epoch>0&&openedEpoch===epoch){
            void lockAndCloseStudioExam(taskId,epoch);
            break;
          }
        }
      },error=>console.warn("Realtime exam close signal unavailable; using server checks:",error));
    }
    examSessionTimer=setInterval(()=>void checkStudioExamSession(),5000);
    // The offline event may have fired before the exam watcher started.
    if(navigator.onLine===false)pauseStudioExamEditing();
    void checkStudioExamSession(taskId);
  }catch(error){console.warn("Studio exam session monitoring unavailable:",error);}
}
window.addEventListener("adminerva:assessment-project-ready",event=>
  void watchStudioExam(String(event.detail?.assessmentId||"")));
window.addEventListener("adminerva:studio-home",()=>{
  if(!examSessionClosing)stopStudioExamWatcher();
  examPolicyPending=false;examPolicy=null;verifiedLaunchContext=null;refreshExamControls();
});
window.addEventListener("adminerva:studio-ready",event=>{
  const project=projectStudio?.getActiveProject?.();
  const taskId=String(project?.assessment?.taskId||"");
  const context=verifiedLaunchContext;
  // Only the verified launch for this exact bound project can clear a lock.
  examPolicyPending=Boolean(taskId&&context?.assessmentId!==taskId);
  examPolicy=taskId&&context?.assessmentId===taskId?{assessmentId:taskId,practicalExam:context.practicalExam===true||context.manualOpenRequired===true}:null;
  refreshExamControls();
  if(editorInstance)updateOutputView();
  if(taskId){
    if(watchedExamId&&watchedExamId!==taskId)stopStudioExamWatcher();
    void watchStudioExam(taskId);
  }else if(watchedExamId)stopStudioExamWatcher();
});
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="visible"&&watchedExamId&&!examSessionClosing)
    void checkStudioExamSession();
});
window.addEventListener("offline",()=>{
  // Do not allow continued local typing while the exam server is unreachable.
  // This is advisory client-side protection; server write closure is authoritative.
  pauseStudioExamEditing();
});
window.addEventListener("online",()=>{
  // Do not unlock from the browser's online event alone. The authoritative
  // session endpoint must verify that the same class session remains open.
  if(watchedExamId&&!examSessionClosing)void checkStudioExamSession(watchedExamId);
});
window.addEventListener("pagehide",()=>stopStudioExamWatcher());

const examRestrictedActions=["importZipBtn","importCodeProjectBtn","legacyImportBtn","undoRestoreBtn",
  "cloudLoadProjectBtn","loadProjectBtn","snapshotBtn","aiTutorBtn","resetBtn","restoreSubmittedSourceBtn","studioXmlLabLink"];
function examRestrictionsActive(){return !guestMode&&(examPolicyPending||examPolicy?.practicalExam===true);}
function refreshExamControls(){
  studentExamNoticeView?.refreshScope();
  const active=examRestrictionsActive(),banner=document.getElementById("studioExamBanner");
  if(active)++zipImportEpoch;
  const indicator=document.getElementById("studioExamIndicator");
  const indicatorButton=document.getElementById("studioExamIndicatorButton");
  const indicatorLabel=document.getElementById("studioExamIndicatorLabel");
  const indicatorTitle=document.getElementById("studioExamIndicatorTitle");
  const indicatorText=document.getElementById("studioExamIndicatorText");
  const assessmentTab=document.querySelector('[data-studio-ribbon-tab="assessment"]');
  const pending=Boolean(examPolicyPending);
  const practical=examPolicy?.practicalExam===true;
  const exportPolicyKey=JSON.stringify([pending,practical,activeAssessmentId()]);
  if(exportPolicyKey!==zipExportPolicyKey){zipExportPolicyKey=exportPolicyKey;++zipExportEpoch;}
  if(banner){
    document.getElementById("studioExamNotice").textContent=pending
      ?"Checking this assessment. Code import and clipboard actions are temporarily restricted."
      :practical
        ?"Practical exam restrictions are active. Code copying/pasting, imports, previous versions and AI helper are disabled. No Exam Integrity observation or Companion monitoring is active."
        :"This assessment does not use practical-exam restrictions.";
  }
  if(indicator){
    indicator.classList.toggle("hidden",!active);
    indicator.dataset.state=pending?"pending":practical?"active":"inactive";
  }
  if(indicatorButton){
    indicatorButton.title=pending
      ?"Checking practical-exam restrictions"
      :"Practical-exam restrictions are active";
  }
  if(indicatorLabel)indicatorLabel.textContent=pending?"Checking exam rules":"Exam restrictions";
  if(indicatorTitle)indicatorTitle.textContent=pending?"Checking exam restrictions…":"Exam restrictions active";
  if(indicatorText)indicatorText.textContent=pending
    ?"Adminerva is checking this assessment. Imports, clipboard actions, previous versions and AI help stay temporarily restricted until the check completes."
    :"Code copying/pasting, imports, previous versions and the AI helper are disabled for this practical exam. These are editor restrictions only. Exam Integrity observation and Companion monitoring are off; no screen or application capture is active.";
  if(assessmentTab){
    if(active)assessmentTab.dataset.examState=pending?"pending":"active";
    else delete assessmentTab.dataset.examState;
    assessmentTab.title=active
      ?(pending?"Checking exam restrictions":"Practical-exam restrictions are active")
      :"";
  }
  for(const id of examRestrictedActions){
    const element=document.getElementById(id);
    if(element){
      // Independent from the capability-specific hidden class; a policy change
      // must not make a previously unavailable or busy action visible.
      element.toggleAttribute("data-exam-restricted",active);
      element.toggleAttribute("inert",active);
      if(active){if(!element.hasAttribute("aria-disabled"))element.setAttribute("aria-disabled","true");}
      else element.removeAttribute("aria-disabled");
    }
  }
  editorInstance?.updateOptions({contextmenu:!active,dragAndDrop:!active});
}
window.adminervaSetStudioExamPolicy=({assessmentId,practicalExam=false}={})=>{
  if(!assessmentId||assessmentId!==activeAssessmentId()||verifiedLaunchContext?.assessmentId!==assessmentId)return;
  // A submission selection must never weaken the verified launch policy.
  examPolicy={assessmentId,practicalExam:verifiedLaunchContext.practicalExam===true||verifiedLaunchContext.manualOpenRequired===true};
  examPolicyPending=false;refreshExamControls();
  if(editorInstance){
    if(cheerpjClient&&!currentBrowserJavaAccess().enabled)stopLiveBrowserJava(true);
    updateOutputView();
  }
};
const inExamCodeField=target=>target instanceof Element&&Boolean(
  target.closest("#editorContainer,#designEditor,#dbSqlInput"));
for(const type of ["copy","cut","paste","drop","dragstart","contextmenu","beforeinput"]){
  document.addEventListener(type,event=>{
    if(!examRestrictionsActive()||!inExamCodeField(event.target))return;
    if(type==="beforeinput"&&!["insertFromPaste","insertFromDrop","insertFromYank"].includes(event.inputType))return;
    event.preventDefault();
  },true);
}
document.addEventListener("keydown",event=>{
  if(!examRestrictionsActive()||!inExamCodeField(event.target))return;
  const key=event.key.toLowerCase();
  if(((event.ctrlKey||event.metaKey)&&["v","c","x"].includes(key))||
    (event.shiftKey&&key==="insert")||(event.ctrlKey&&key==="insert"))event.preventDefault();
},true);

function inferAssessmentProjectSetup(task={}){
  const explicit=String(task.studioProjectProfile||task.studioProjectSetup||"auto").trim().toLowerCase();
  const profiles={
    "java-console":{templateId:"java-console",config:{javaVersion:"17",runMode:"console",database:false,design:false}},
    "java-desktop":{templateId:"java-desktop",config:{javaVersion:"17",runMode:"desktop",database:false,design:true}},
    "java-database":{templateId:"java-console",config:{javaVersion:"17",runMode:"console",database:true,design:false}},
    "java-desktop-database":{templateId:"java-information",config:{javaVersion:"17",runMode:"desktop",database:true,design:true}},
    "web":{templateId:"web",config:{runMode:"web",database:false,design:false}},
    "python-console":{templateId:"python-console",config:{runMode:"console",database:false,design:false}}
  };
  if(profiles[explicit])return profiles[explicit];

  const text=[task.title,task.description,task.instructions,task.subject,task.assessmentType]
    .filter(Boolean).join(" ").toLowerCase();

  if(/\bpython\b/.test(text))
    return {templateId:"python-console",config:{runMode:"console",database:false,design:false}};
  if(/\b(html|css|javascript|web app|web page|website|browser app)\b/.test(text))
    return {templateId:"web",config:{runMode:"web",database:false,design:false}};

  // Auto mode is intentionally conservative. Negative requirements such as
  // "do not use a GUI" must not be interpreted as a positive desktop request.
  // Explicit console wording also wins over incidental GUI terminology.
  const consoleRequired=/\b(java\s+console|console[- ](?:based|application|program)|command[- ]line(?:\s+(?:application|program))?|\bcli\b|terminal[- ]based)\b/.test(text);
  const noDesktop=
    /\b(?:without|no|not using|do not use|don't use|must not use|avoid)\s+(?:an?\s+)?(?:java\s+)?(?:gui|graphical user interface|swing|awt|jframe|jpanel|jdialog|desktop(?:\s+(?:gui|application))?)\b/.test(text)||
    /\b(?:gui|graphical user interface|swing|awt|jframe|jpanel|jdialog|desktop(?:\s+(?:gui|application))?)\s+(?:is|are)\s+not\s+(?:required|allowed|needed|permitted)\b/.test(text);
  const noDatabase=
    /\b(?:without|no|not using|do not use|don't use|must not use|avoid)\s+(?:an?\s+)?(?:sql\s+)?(?:database|jdbc|java\.sql|adminerva db|sqlite|mysql|postgres(?:ql)?)\b/.test(text)||
    /\b(?:database|jdbc|sql|adminerva db|sqlite|mysql|postgres(?:ql)?)\s+(?:is|are)\s+not\s+(?:required|allowed|needed|permitted)\b/.test(text);
  const database=!noDatabase&&/\b(jdbc|java\.sql|sql database|relational database|database connection|adminerva db|sqlite|mysql|postgres(?:ql)?)\b/.test(text);
  const desktop=!consoleRequired&&!noDesktop&&
    /\b(swing|awt|jframe|jpanel|jdialog|graphical user interface|gui|desktop gui|desktop application)\b/.test(text);

  if(database&&desktop)
    return {templateId:"java-information",config:{javaVersion:"17",runMode:"desktop",database:true,design:true}};
  if(database)
    return {templateId:"java-blank",config:{javaVersion:"17",runMode:"console",database:true,design:false}};
  if(desktop)
    return {templateId:"java-desktop",config:{javaVersion:"17",runMode:"desktop",database:false,design:true}};

  // Java/OOP/fundamentals/default programming assessments start with the smallest
  // useful workspace: one Java console project, no DB and no design surface.
  return {templateId:"java-console",config:{javaVersion:"17",runMode:"console",database:false,design:false}};
}
async function resolveAssessmentProjectContext(assessmentId,studioSchool){
  if(!assessmentId)return null;
  if(studioSchool){
    try{
      const tasks=await listV4StudioAssignments(assessmentId);
      if(!Array.isArray(tasks))throw Error("Verified school assignments are unavailable. Reconnect before opening an assessment.");
      const task=tasks.find(item=>item.taskId===assessmentId);
      if(task){
        if(task.submissionSource!=="studio")throw Error("This assessment is not configured for Adminerva Studio.");
        if(task.manualOpenRequired===true&&task.manualAccessState!=="open")
          throw Error(["closed","closing","held"].includes(task.manualAccessState)
            ?"Your teacher has closed this Studio exam session. Return to My Assessments and wait for the next class opening."
            :"Your teacher has not opened this section's Studio exam yet. Return to My Assessments.");
        return {...task,assessmentId:task.taskId,taskId:task.taskId,schoolId:studioSchool.schoolId,canonicalV4:true};
      }
    }catch(error){
      // A failed canonical lookup is not evidence that the task is legacy.
      throw error;
    }
  }
  if(studioSchool?.compatibilityMode==="v4_only"||document.getElementById("adminerva-nav")?.dataset.v4OnlyStudent==="true")
    throw Error("This assessment is not assigned in your verified school.");
  const snapshot=await getDocFromServer(doc(db,"assessments",assessmentId));
  if(!snapshot.exists())throw Error("This Studio assessment is no longer available.");
  const task={id:snapshot.id,...snapshot.data()};
  if(task.published===false)throw Error("This Studio assessment is not published.");
  if(task.submissionSource!=="studio"&&task.assessmentFormat!=="studio_code")
    throw Error("This assessment is not configured for Adminerva Studio.");
  return {
    ...task,assessmentId:task.id,taskId:task.id,canonicalV4:false,
    title:task.title||"Studio Assessment",
    description:task.description||task.taskContext||"",
    instructions:task.instructions||task.taskInstructions||task.taskContext||"",
    subject:task.subject||"Computer Programming",
    assessmentType:task.assessmentType||task.type||"Assessment",
    personalizedTask:task.personalizedTask||{enabled:task.assessmentMode==="personalized"}
  };
}
async function provisionAssessmentProject(assessmentId,studioSchool){
  const context=await resolveAssessmentProjectContext(assessmentId,studioSchool);
  if(!context)return null;
  verifiedLaunchContext=context;
  const setup=inferAssessmentProjectSetup(context);
  const variant=window.adminervaStudioAssessmentVariant;
  const result=await projectStudio.ensureAssessmentProject({
    assessmentId:context.assessmentId,taskId:context.taskId,title:context.title,
    projectTitle:context.title,description:context.description,instructions:context.instructions,
    assessmentType:context.assessmentType,subject:context.subject,offeringId:context.canonicalV4?context.offeringId||"":"",
    assessmentOrigin:context.canonicalV4?"school":"legacy",
    requestedProjectId:(context.canonicalV4||(!context.practicalExam&&!context.manualOpenRequired))?(new URL(location.href).searchParams.get("project")||""):"",
    manualSessionEpoch:Number(context.manualSessionEpoch||0),
    personalized:context.personalizedTask?.enabled===true||context.assessmentMode==="personalized",
    studioProjectProfile:context.studioProjectProfile||"auto",
    variantId:variant?.assessmentId===context.assessmentId?variant.variantId:"",
    attempt:variant?.assessmentId===context.assessmentId?variant.attempt:null,
    templateId:setup.templateId,config:setup.config
  });
  window.adminervaAssessmentProjectContext={...context,projectId:result?.projectId||"",created:result?.created===true};
  if(result?.project){
    // The controller owns persistence status; opening a task is not proof of a save.
    window.dispatchEvent(new CustomEvent("adminerva:assessment-project-ready",{detail:{
      assessmentId:context.assessmentId,projectId:result.projectId,created:result.created===true
    }}));
  }
  // A variant may finish loading while the project is being provisioned. Reconcile the existing binding without replacing source.
  const latestVariant=window.adminervaStudioAssessmentVariant;
  if(result?.project&&latestVariant?.assessmentId===assessmentId)
    await refreshAssignedVariantBinding(latestVariant).catch(error=>console.warn("Assessment variant binding pending:",error));
  return result;
}

// ==========================================
// 2. INITIALIZATION
// ==========================================
async function initializePlayground() {
  const end = window.beginLoading?.("Preparing code editor…", document.getElementById("editorContainer")) || (() => {});
  try {
  // Auth guard controls visibility. Do not expose a workspace while access is pending.

  require.config({
    paths: {
      vs: "https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.44.0/min/vs",
    },
  });
  require(["vs/editor/editor.main"], async function () {
    try {
    monaco.editor.defineTheme("adminervaDark", {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "64748b", fontStyle: "italic" },
        { token: "keyword", foreground: "22d3ee", fontStyle: "bold" },
        { token: "string", foreground: "a5f3fc" },
        { token: "number", foreground: "38bdf8" },
      ],
      colors: {
        "editor.background": "#0f172a",
        "editor.foreground": "#f8fafc",
        "editorCursor.foreground": "#22d3ee",
        "editor.lineHighlightBackground": "#1e293b",
        "editorLineNumber.foreground": "#475569",
        "editorIndentGuide.background": "#1e293b",
      },
    });

    editorInstance = monaco.editor.create(
      document.getElementById("editorContainer"),
      {
        theme: "adminervaDark",
        automaticLayout: true,
        fontSize: readStudioEditorFontSize(),
        fontFamily: "Fira Code, monospace",
        minimap: { enabled: false },
        padding: { top: 16 },
      },
    );

    refreshExamControls();
    document.getElementById("editorLoading")?.classList.add("hidden");

    bindUIEvents();
    initializeMobileStudio();
    initializeStudioEditorTouchGestures();
    initializeStudioPreferences();
    studioRuntimeIntegration=installStudioRuntime({
      monaco,editor:editorInstance,auth,guest:guestMode,
      getLanguage:()=>currentLang,
      getFiles:models=>models
        ?Object.fromEntries(Object.entries(workspaceFiles).map(([name,file])=>[name,file.model]))
        :currentState().files,
      getEntry:()=>compilerEntry(),
      getProjectId:()=>projectStudio?.getActiveProject?.()?.id||null,
      save:()=>persistWorkspace(),switchFile:filename=>switchTab(filename),
      showRecoveredSnapshot:frozen=>{
        // This is an ephemeral review of server-frozen source. Never write it into
        // a locally stored project or silently overwrite a different device's work.
        if(projectStudio?.showHome?.()===false)throw Error('Save the current device draft before recovering an execution.');
        createWorkspace('java',frozen.files,Object.keys(frozen.files),frozen.entry);
        document.getElementById('projectHome')?.classList.add('hidden');
        document.getElementById('studioShell')?.classList.remove('hidden');
        const title=document.getElementById('activeProjectTitle');
        const meta=document.getElementById('activeProjectMeta');
        if(title)title.textContent='Recovered Java execution';
        if(meta)meta.textContent='Server-frozen, read-only project snapshot';
      },
      leaveRecoveredSnapshot:()=>{
        projectStudio?.showHome?.();
        const title=document.getElementById('activeProjectTitle');
        const meta=document.getElementById('activeProjectMeta');
        if(title)title.textContent='Code project';
        if(meta)meta.textContent='Java project';
      },
      recordRun:run=>projectStudio?.recordRun?.(run)
    });
    syncStudioEditorZoomLabel();
    initResizer();
    setupWebConsoleHook();
    setupJavaDesktopHook();

    const urlParams = new URLSearchParams(window.location.search);
    const snapshotId = urlParams.get("id");

    try {
      await auth.authStateReady();
    } catch (error) {
      console.warn("Unable to confirm sign-in:", error);
    }
    if (!auth.currentUser && !guestMode) {
      alert("Sign in to open your private Playground workspace.");
      return;
    }
    loadedOwnerUid=auth.currentUser?.uid||(guestMode?"public-visitor-v1":null);
    auth.onAuthStateChanged(user=>{
      const nextOwner=user?.uid||(guestMode?"public-visitor-v1":null);
      if(nextOwner===loadedOwnerUid)return;
      studentExamNoticeView?.clear();
      // Save only to the account that loaded this editor, then reopen cleanly.
      persistWorkspace();
      executionSequence++;
      executionController?.abort();
      if(cheerpjClient)stopLiveBrowserJava(true);
      discardPreparedJava();
      clearTimeout(autoSaveTimeout);
      document.getElementById("workspaceContainer")?.setAttribute("inert","");
      window.location.reload();
    });
    document.getElementById("legacyImportBtn")?.classList.toggle("hidden",
      !localStorage.getItem("Adminerva_Playground_Workspace"));
    const requestedPractice=urlParams.get("practice")==="1";
    if(requestedPractice){
      document.getElementById("studioShell")?.classList.remove("hidden");
      document.querySelector(".studio-project-bar")?.classList.add("hidden");
      document.querySelector(".studio-tabs")?.classList.add("hidden");
      const transfer=readPracticeTransfer(sessionStorage,ownerUid());
      if(transfer){
        practiceMode=true;
        practiceTransfer=transfer;
        const savedScratch=transfer.scratch;
        const scratch=validPlaygroundState(savedScratch)&&savedScratch.lang===transfer.workspace.lang
          ?savedScratch:transfer.workspace;
        createWorkspace(scratch.lang,scratch.files,scratch.fileOrder,scratch.activeFilename,scratch.folders,scratch.projectOrder);
        enablePracticeSandbox();
        showSaveStatus("Practice sandbox — separate from personal projects");
      }else{
        alert("This practice session expired or belongs to another account. Your personal workspace is unchanged.");
        loadLocalWorkspace();
      }
    }else if (snapshotId) {
      document.getElementById("studioShell")?.classList.remove("hidden");
      document.querySelector(".studio-project-bar")?.classList.add("hidden");
      document.querySelector(".studio-tabs")?.classList.add("hidden");
      await loadSnapshot(snapshotId);
    } else {
      const uid=ownerUid();
      let studioSchool=null;
      try{studioSchool=await currentV4StudioSchool();}catch{}
      const v4OnlyStudent=document.getElementById("adminerva-nav")?.dataset.v4OnlyStudent==="true";
      if(v4OnlyStudent&&!studioSchool){
        document.getElementById("projectHome")?.classList.remove("hidden");
        document.getElementById("studioShell")?.classList.add("hidden");
        const list=document.getElementById("codeProjectList");
        if(list)list.innerHTML='<div class="studio-empty-card"><strong>Choose a verified school</strong><p>Select your active school before opening or creating an Adminerva Studio project.</p></div>';
        return;
      }
      const legacyAvailable=PLAYGROUND_LANGUAGES.some(lang=>Boolean(readPlaygroundDraft(localStorage,uid,lang)));
      projectStudio=createProjectStudio({
        uid,
        openProject:openNamedProject,
        captureState:currentState,
        onConfigChange:applyNamedProjectConfig,
        onRevealEvidence:({file,line,column,length})=>{
          const model=workspaceFiles[file]?.model;
          if(!model||!editorInstance)return false;
          const validLine=Math.max(1,Math.min(model.getLineCount(),Math.trunc(Number(line)||1)));
          switchTab(file);
          const endColumn=model.getLineMaxColumn(validLine);
          const startColumn=Math.max(1,Math.min(endColumn,Math.trunc(Number(column)||1)));
          const targetEnd=Math.max(startColumn,Math.min(endColumn,startColumn+Math.min(80,Math.max(1,Math.trunc(Number(length)||1)))));
          editorInstance.setSelection({startLineNumber:validLine,startColumn,endLineNumber:validLine,endColumn:targetEnd});
          editorInstance.revealLineInCenter(validLine);
          // On phones, show highlighted evidence without forcing the soft keyboard open.
          if(!window.matchMedia("(max-width:767px)").matches)editorInstance.focus();
          return true;
        },
        legacyDraftAvailable:legacyAvailable,
        importLegacyDraft:importLegacyDraftAsProject,
        cloudEnabled:!guestMode,
        guest:guestMode,
        projectScope:studioSchool?.compatibilityMode==="v4_only"?"school_"+studioSchool.schoolId:"",
        verifiedSchoolId:studioSchool?.schoolId||"",
        canTransferCode:()=>!examRestrictionsActive()
      });
      const requestedProject=urlParams.get("codeProject");
      const requestedAssessment=urlParams.get("assessment");
      if(requestedAssessment){
        try{
          await provisionAssessmentProject(requestedAssessment,studioSchool);
        }catch(error){
          console.error("Assessment Studio project provisioning failed:",error);
          projectStudio.showHome();
          const list=document.getElementById("codeProjectList");
          if(list)list.insertAdjacentHTML("afterbegin",
            '<div class="studio-empty-card"><strong>Assessment project could not be prepared</strong><p>'+
            String(error?.message||"Return to My Assessments and retry.").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]))+
            '</p></div>');
        }
      }else if(requestedProject)await projectStudio.openProjectById(requestedProject);
      else projectStudio.showHome();
      // Rejoin a queued/running server execution without replacing the school-scoped project.
      void studioRuntimeIntegration?.recover();
    }
    } finally { end(); }
  }, () => { end(); document.getElementById("editorLoading").textContent = "Editor could not load. Check your connection and reload; saved drafts are unchanged."; });
  } catch (error) { end(); document.getElementById("editorLoading").textContent = "Editor unavailable. Saved drafts are unchanged. Reload to retry."; }
}
async function refreshAssignedVariantBinding(variant){
  const assessmentId=new URLSearchParams(location.search).get("assessment");
  if(!assessmentId||variant?.assessmentId!==assessmentId||!projectStudio||auth.currentUser?.uid!==loadedOwnerUid)return;
  const active=projectStudio.getActiveProject?.();
  if(!active?.assessment||active.assessment.assessmentId!==assessmentId)return;
  if(active.assessment.variantId===variant.variantId&&Number(active.assessment.attempt)===Number(variant.attempt)&&active.assessment.personalized===true){if(editorInstance)updateOutputView();return;}
  await projectStudio.ensureAssessmentProject({
    assessmentId,taskId:assessmentId,title:active.assessment.title||active.title,
    assessmentType:active.assessment.assessmentType||"Assessment",
    subject:active.assessment.subject||"Computer Programming",
    offeringId:active.assessment.offeringId||"",personalized:true,
    assessmentOrigin:active.assessment.assessmentOrigin|| (active.assessment.offeringId?"school":""),
    manualSessionEpoch:Number(active.assessment.sessionEpoch||0),
    studioProjectProfile:active.assessment.studioProjectProfile||"auto",
    variantId:variant.variantId||"",attempt:variant.attempt,
    templateId:active.template,config:active.config
  });
  if(editorInstance&&auth.currentUser?.uid===loadedOwnerUid&&projectStudio?.getActiveProject?.()?.id===active.id)updateOutputView();
}
window.addEventListener("adminerva:studio-variant-ready",event=>{
  void refreshAssignedVariantBinding(event.detail).catch(error=>console.warn("Assessment project variant metadata was not refreshed:",error));
});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",initializePlayground,{once:true});
else void initializePlayground();

// ==========================================
// 3. WORKSPACE & FILE MANAGEMENT
// ==========================================
function assessmentRuntimeManaged(){
  return projectStudio?.getActiveProject?.()?.assessment?.provisionedBy==="assessment-launch";
}
function applyNamedProjectConfig(config={}){
  if(currentLang==="java"){
    javaRunMode=config.runMode==="desktop"?"desktop":"console";
    try{localStorage.setItem(JAVA_RUN_MODE_KEY,javaRunMode);}catch{}
  }
  updateOutputView();
}

function openNamedProject(project){
  if(!project)return;
  discardPreparedJava();
  if(cheerpjClient)stopLiveBrowserJava(true);
  browserTerminalSession=false;javaEngine='auto';
  createWorkspace(project.lang,project.state?.files,project.state?.fileOrder,project.state?.activeFilename,project.state?.folders,project.state?.projectOrder);
  applyNamedProjectConfig(project.config||{});
  const langSelect=document.getElementById("languageSelect");
  if(langSelect){langSelect.value=project.lang;langSelect.disabled=true;langSelect.classList.add('hidden');langSelect.title="Language is set by this project.";}
  workspaceDirty=false;localSaveFailed=false;
  // Named project persistence status is owned by the project controller.
}

function importLegacyDraftAsProject(){
  const uid=ownerUid();if(!uid)return;
  let chosen=null;
  try{chosen=localStorage.getItem(playgroundLanguageKey(uid))||"java";}catch{chosen="java";}
  let state=readPlaygroundDraft(localStorage,uid,chosen);
  if(!state){
    for(const lang of PLAYGROUND_LANGUAGES){state=readPlaygroundDraft(localStorage,uid,lang);if(state){chosen=lang;break;}}
  }
  if(!state)return alert("No older local playground draft was found.");
  if(projectStudio&&!projectStudio.canCreateProject())return alert("Guest project limit reached. Export or delete a project before importing this older draft.");
  const limits=projectStudio?.getLimits?.()||{maxFiles:100,maxProjectBytes:780000};
  if((state.fileOrder||[]).length>limits.maxFiles)return alert("This older draft has more files than this project tier allows.");
  if(new TextEncoder().encode(JSON.stringify(state)).length>limits.maxProjectBytes)return alert("This older draft is larger than this project tier allows. Export it as a ZIP from the legacy workspace first.");
  const templateByLang={java:"java-blank",python:"python-console",web:"web"};
  const project=createCodeProject(localStorage,uid,{title:"Imported "+chosen.toUpperCase()+" Project",templateId:templateByLang[chosen]||"java-blank",
    config:{runMode:chosen==="web"?"web":"console",database:false}});
  project.lang=chosen;project.state={lang:chosen,files:state.files,fileOrder:state.fileOrder,activeFilename:state.activeFilename,
    folders:state.folders||[],projectOrder:state.projectOrder||state.fileOrder};
  saveCodeProject(localStorage,uid,project);
  projectStudio?.activateProject(project);
}

function createWorkspace(lang, initialFiles, initialOrder, initialActive,initialFolders=[],initialProjectOrder=[]) {
  if(executionController){executionSequence++;executionController.abort();}
  stopJavaDesktop(true);
  currentLang = lang;
  const langSelect = document.getElementById("languageSelect");
  if (langSelect) langSelect.value = lang;

  Object.values(workspaceFiles).forEach((f) => f.model.dispose());
  workspaceFiles = {};
  fileOrder = [];
  workspaceFolders=Array.isArray(initialFolders)?initialFolders.filter(p=>{try{return projectPath(p)===p;}catch{return false;}}).slice(0,100):[];
  projectOrder=Array.isArray(initialProjectOrder)?initialProjectOrder.filter(p=>{try{return projectPath(p)===p;}catch{return false;}}).slice(0,200):[...workspaceFolders];
  selectedProjectPath="";selectedProjectFolder=false;

  const safeLang = PLAYGROUND_LANGUAGES.includes(lang) ? lang : "java";
  currentLang = safeLang;
  if (langSelect) langSelect.value = safeLang;
  const filesToCreate = initialFiles || {
    [languageConfig[safeLang].defaultFile]: languageConfig[safeLang].defaultCode,
  };

  const orderToUse = initialOrder || Object.keys(filesToCreate);

  orderToUse.forEach((filename) => {
    if (filesToCreate[filename] !== undefined) {
      addFile(filename, filesToCreate[filename], false);
    }
  });

  projectOrder=normalizedProjectOrder(projectOrder);
  if (fileOrder.length > 0) switchTab(fileOrder.includes(initialActive) ? initialActive : fileOrder[0]);
  updateOutputView();
}

function studioFileLanguage(filename){
  const name=String(filename).toLowerCase(),extension=name.split(".").at(-1);
  const languages={java:"java",py:"python",cs:"csharp",cpp:"cpp",cc:"cpp",cxx:"cpp",h:"cpp",hpp:"cpp",c:"c",dart:"dart",css:"css",scss:"scss",less:"less",js:"javascript",mjs:"javascript",cjs:"javascript",ts:"typescript",html:"html",htm:"html",json:"json",xml:"xml",md:"markdown",txt:"plaintext",sql:"sql",properties:"ini"};
  return languages[extension]||languageConfig[currentLang]?.monaco||"plaintext";
}
function addFile(filename, content = "", autoSwitch = true) {
  try{filename=projectPath(filename);}catch(error){alert(error.message);return;}
  if(fileOrder.length>=100)return alert("A workspace supports up to 100 files. Export this project before starting another.");
  if(workspaceFolders.includes(filename))return alert("A folder already uses that path.");
  if (workspaceFiles[filename]) return alert("File already exists!");

  const syntax=studioFileLanguage(filename);

  const model = monaco.editor.createModel(content, syntax);
  workspaceFiles[filename] = { model };
  fileOrder.push(filename);
  if(!projectOrder.includes(filename))projectOrder.push(filename);

  model.onDidChangeContent(event => {
    triggerAutoSave();
    // Research sidecar receives counts only; never editor values or changed text.
    window.dispatchEvent(new CustomEvent("adminerva:studio-edit-observed",{detail:{count:Math.min(100,event.changes?.length||1)}}));
    monaco.editor.setModelMarkers(model, "judge0", []);
  });

  if (autoSwitch) switchTab(filename);
  else renderTabs();
}

function switchTab(filename) {
  if (!workspaceFiles[filename]) return;
  activeFilename = filename;
  selectedProjectPath=filename;selectedProjectFolder=false;
  editorInstance.setModel(workspaceFiles[filename].model);
  const path=document.getElementById("activeFilePath");if(path)path.textContent=filename;
  renderTabs();
}

// ------------------------------------------
// 3B. RENAME & DELETE LOGIC
// ------------------------------------------
window.renameFile = function (oldName) {
  let newName = prompt(`New file path for ${oldName}:`, oldName);
  if (!newName || newName.trim() === "" || newName === oldName) return;
  try{
    newName=projectPath(newName);
    const oldLeaf=String(oldName).split("/").at(-1)||"";
    const newLeaf=String(newName).split("/").at(-1)||"";
    if(currentLang==="java"&&oldLeaf.toLowerCase().endsWith(".java")&&!newLeaf.includes(".")){
      newName+=".java";
    }
  }catch(error){return alert(error.message);}
  if(workspaceFolders.includes(newName))return alert("A folder already uses that path.");
  if (workspaceFiles[newName])
    return alert("A file with that name already exists!");

  const content = workspaceFiles[oldName].model.getValue();
  workspaceFiles[oldName].model.dispose();
  delete workspaceFiles[oldName];

  const idx = fileOrder.indexOf(oldName);
  fileOrder.splice(idx, 1);

  const syntax=studioFileLanguage(newName);

  const model = monaco.editor.createModel(content, syntax);
  workspaceFiles[newName] = { model };
  fileOrder.splice(idx, 0, newName);
  projectOrder=normalizedProjectOrder(projectOrder.map(path=>path===oldName?newName:path));

  model.onDidChangeContent(() => {
    triggerAutoSave();
    monaco.editor.setModelMarkers(model, "judge0", []);
  });

  if (activeFilename === oldName) activeFilename = newName;
  switchTab(activeFilename);
  triggerAutoSave();
};

window.deleteFile = function (filename) {
  if (fileOrder.length === 1) return alert("Keep at least one file in the workspace. Use Reset for a new project.");
  if (confirm(`Are you sure you want to delete ${filename}?`)) {
    workspaceFiles[filename].model.dispose();
    delete workspaceFiles[filename];

    const idx = fileOrder.indexOf(filename);
    fileOrder.splice(idx, 1);
    projectOrder=normalizedProjectOrder(projectOrder.filter(path=>path!==filename));

    if (activeFilename === filename && fileOrder.length > 0)
      switchTab(fileOrder[0]);
    else renderTabs();

    triggerAutoSave();
  }
};

window.promptNewFile = function () {
  if(projectStudio?.getActiveProject()&&!projectStudio.canAddFile())return alert("This project reached its file limit. Delete a file or export the project before adding another.");
  const selectedParent=selectedProjectPath&&!selectedProjectFolder?projectParent(selectedProjectPath):"";
  const folder=selectedProjectFolder?selectedProjectPath:(selectedParent||activeFilename.split("/").slice(0,-1).join("/"));
  const name = prompt("New file path (for example src/Student.java or styles/main.css):",folder?folder+"/":"");
  if (name && name.trim()) {
    addFile(name.trim());
    triggerAutoSave();
  }
};

// ------------------------------------------
// 3C. TAB RENDERING & DRAG/DROP
// ------------------------------------------
function renderTabs() {
  const container = document.getElementById("fileTabsContainer");
  if (!container) return;
  container.innerHTML = "";

  fileOrder.forEach((filename, index) => {
    const isActive = filename === activeFilename;
    const tabClass = isActive
      ? "bg-[#0f172a] text-cyan-400 border-t-2 border-cyan-400"
      : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-slate-200 border-t-2 border-transparent";

    const tab=document.createElement("div");tab.className="px-4 py-2 cursor-pointer flex items-center gap-2 text-xs font-bold transition relative group tab-element "+tabClass;
    tab.draggable=!window.matchMedia('(max-width:767px)').matches;tab.dataset.index=index;tab.dataset.filename=filename;tab.setAttribute("role","tab");tab.setAttribute("aria-selected",String(isActive));tab.tabIndex=isActive?0:-1;
    const label=document.createElement("span");label.textContent=filename.split("/").at(-1);label.title=filename;tab.append(label);
    tab.addEventListener("dblclick",()=>window.renameFile(filename));
    tab.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();switchTab(filename);}});
    if(fileOrder.length>1){const close=document.createElement("button");close.textContent="×";close.setAttribute("aria-label","Delete "+filename);close.onclick=event=>{event.stopPropagation();window.deleteFile(filename);};tab.append(close);}
    container.append(tab);
  });

  container.insertAdjacentHTML(
    "beforeend",
    `
    <button onclick="window.promptNewFile()" class="text-slate-400 hover:text-white px-4 h-full flex items-center justify-center font-bold text-lg hover:bg-slate-800 transition shrink-0" title="Add new file">+</button>
  `,
  );

  attachTabEvents();
  renderFileTree();
  studioRuntimeIntegration?.scheduleDiagnostics();
  if(window.matchMedia('(max-width:767px)').matches){
    requestAnimationFrame(()=>{
      const tab=container.querySelector('.tab-element[aria-selected="true"]');
      if(!tab||!container.clientWidth)return;
      const tabRect=tab.getBoundingClientRect(),hostRect=container.getBoundingClientRect();
      if(tabRect.left<hostRect.left)container.scrollLeft+=tabRect.left-hostRect.left;
      else if(tabRect.right>hostRect.right)container.scrollLeft+=tabRect.right-hostRect.right;
    });
  }
}

function currentFolderPaths(){
  return new Set([...workspaceFolders,...parentFolders([...fileOrder,...workspaceFolders.map(path=>path+"/.keep")])]);
}
function projectParent(path){return path.split("/").slice(0,-1).join("/");}
function normalizedProjectOrder(order=projectOrder){
  const visible=new Set([...currentFolderPaths(),...fileOrder]),next=[];
  for(const path of Array.isArray(order)?order:[])if(visible.has(path)&&!next.includes(path))next.push(path);
  for(const path of [...visible].sort())if(!next.includes(path))next.push(path);
  return next;
}
function orderedFolders(){
  const folders=currentFolderPaths();
  return normalizedProjectOrder(projectOrder).filter(path=>folders.has(path));
}
function orderedExplorerChildren(parent=""){
  projectOrder=normalizedProjectOrder(projectOrder);
  return projectOrder.filter(path=>projectParent(path)===parent);
}
function explorerTargetPath(source,targetFolder=""){
  return projectPath((targetFolder?targetFolder+"/":"")+source.split("/").at(-1));
}
function canMoveProjectItem(source,isFolder,targetFolder){
  try{
    const target=explorerTargetPath(source,targetFolder),allFolders=currentFolderPaths();
    if(target===source||workspaceFiles[target]||allFolders.has(target))return false;
    if(isFolder&&(targetFolder===source||targetFolder.startsWith(source+"/")))return false;
    if(!isFolder)return Boolean(workspaceFiles[source]);
    const movingFiles=fileOrder.filter(path=>path.startsWith(source+"/"));
    const movingFolders=[...allFolders].filter(path=>path===source||path.startsWith(source+"/"));
    const outsideFiles=new Set(fileOrder.filter(path=>!path.startsWith(source+"/")));
    const outsideFolders=new Set([...allFolders].filter(path=>path!==source&&!path.startsWith(source+"/")));
    const mapping=path=>target+path.slice(source.length);
    return !movingFiles.some(path=>outsideFiles.has(mapping(path)))&&!movingFolders.some(path=>outsideFolders.has(mapping(path)));
  }catch{return false;}
}
function moveProjectItem(source,isFolder,targetFolder){
  if(!canMoveProjectItem(source,isFolder,targetFolder))return false;
  const target=explorerTargetPath(source,targetFolder);
  if(!isFolder){
    const file=workspaceFiles[source];delete workspaceFiles[source];workspaceFiles[target]=file;
    fileOrder=fileOrder.map(path=>path===source?target:path);
    projectOrder=normalizedProjectOrder(projectOrder.map(path=>path===source?target:path));
    projectOrder=[...projectOrder.filter(path=>path!==target),target];
    if(activeFilename===source)activeFilename=target;
    selectedProjectPath=target;selectedProjectFolder=false;
  }else{
    const mapping=path=>path===source?target:path.startsWith(source+"/")?target+path.slice(source.length):path;
    workspaceFiles=Object.fromEntries(Object.entries(workspaceFiles).map(([path,file])=>[mapping(path),file]));
    fileOrder=fileOrder.map(mapping);workspaceFolders=workspaceFolders.map(mapping);
    projectOrder=normalizedProjectOrder(projectOrder.map(mapping));
    projectOrder=[...projectOrder.filter(path=>path!==target),target];
    activeFilename=mapping(activeFilename);selectedProjectPath=target;selectedProjectFolder=true;
  }
  const activePath=document.getElementById("activeFilePath");if(activePath)activePath.textContent=activeFilename;
  renderTabs();triggerAutoSave();showSaveStatus("Moved to "+(targetFolder||"project root"));
  return true;
}
function reorderProjectSibling(source,target,placement){
  if(source===target||projectParent(source)!==projectParent(target)||!["before","after"].includes(placement))return false;
  projectOrder=normalizedProjectOrder(projectOrder);
  const siblings=projectOrder.filter(path=>projectParent(path)===projectParent(source));
  if(!siblings.includes(source)||!siblings.includes(target))return false;
  const next=siblings.filter(path=>path!==source),targetIndex=next.indexOf(target);
  next.splice(targetIndex+(placement==="after"?1:0),0,source);
  let index=0;
  projectOrder=projectOrder.map(path=>projectParent(path)===projectParent(source)?next[index++]:path);
  selectedProjectPath=source;selectedProjectFolder=currentFolderPaths().has(source);
  renderTabs();triggerAutoSave();showSaveStatus("Explorer order updated");
  return true;
}
function clearExplorerDropState(){
  const tree=document.getElementById("projectTree");if(!tree)return;
  tree.classList.remove("pg-dragging");
  tree.querySelectorAll("[data-drop-active]").forEach(node=>delete node.dataset.dropActive);
  tree.querySelectorAll("[data-insert]").forEach(node=>delete node.dataset.insert);
  tree.querySelectorAll(".pg-drag-source").forEach(node=>node.classList.remove("pg-drag-source"));
}
function bindExplorerDrag(node,path,isFolder){
  node.draggable=true;
  node.addEventListener("dragstart",event=>{
    explorerDrag={path,isFolder};event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain",path);
    node.classList.add("pg-drag-source");document.getElementById("projectTree")?.classList.add("pg-dragging");
  });
  node.addEventListener("dragend",()=>{explorerDrag=null;clearExplorerDropState();});
}
function bindExplorerDrop(node,targetFolder){
  node.addEventListener("dragover",event=>{
    if(!explorerDrag||!canMoveProjectItem(explorerDrag.path,explorerDrag.isFolder,targetFolder))return;
    event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect="move";node.dataset.dropActive="true";
  });
  node.addEventListener("dragleave",event=>{if(!node.contains(event.relatedTarget))delete node.dataset.dropActive;});
  node.addEventListener("drop",event=>{
    if(!explorerDrag)return;
    event.preventDefault();event.stopPropagation();
    const moving=explorerDrag;explorerDrag=null;clearExplorerDropState();moveProjectItem(moving.path,moving.isFolder,targetFolder);
  });
}
function bindExplorerItemDrop(node,path,isFolder){
  node.addEventListener("dragover",event=>{
    if(!explorerDrag)return;
    delete node.dataset.dropActive;delete node.dataset.insert;
    const sameParent=projectParent(explorerDrag.path)===projectParent(path);
    const rect=node.getBoundingClientRect(),ratio=rect.height?((event.clientY-rect.top)/rect.height):.5;
    const reorderZone=sameParent&&explorerDrag.path!==path&&(!isFolder||ratio<.28||ratio>.72);
    if(reorderZone){
      event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect="move";
      node.dataset.insert=ratio<.5?"before":"after";return;
    }
    if(isFolder&&canMoveProjectItem(explorerDrag.path,explorerDrag.isFolder,path)){
      event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect="move";node.dataset.dropActive="true";
    }
  });
  node.addEventListener("dragleave",event=>{
    if(!node.contains(event.relatedTarget)){delete node.dataset.dropActive;delete node.dataset.insert;}
  });
  node.addEventListener("drop",event=>{
    if(!explorerDrag)return;
    const placement=node.dataset.insert,moving=explorerDrag;
    if(placement){
      event.preventDefault();event.stopPropagation();explorerDrag=null;clearExplorerDropState();
      reorderProjectSibling(moving.path,path,placement);return;
    }
    if(isFolder&&canMoveProjectItem(moving.path,moving.isFolder,path)){
      event.preventDefault();event.stopPropagation();explorerDrag=null;clearExplorerDropState();
      moveProjectItem(moving.path,moving.isFolder,path);
    }
  });
}
function renderFileTree(){
  const tree=document.getElementById("projectTree");if(!tree)return;
  const open=new Set([...tree.querySelectorAll("details[open]")].map(n=>n.dataset.path));
  tree.replaceChildren();
  const rootDrop=document.createElement("div");rootDrop.className="pg-drop-root";rootDrop.textContent="Move to project root";rootDrop.setAttribute("aria-hidden","true");
  bindExplorerDrop(rootDrop,"");tree.append(rootDrop);
  tree.oncontextmenu=event=>{
    if(event.target.closest("button.pg-file,summary"))return;
    event.preventDefault();selectedProjectPath="";selectedProjectFolder=true;showExplorerContextMenu(event,{root:true});
  };
  const folders=orderedFolders(),folderSet=new Set(folders);
  function children(box,parent=""){
    for(const path of orderedExplorerChildren(parent)){
      if(folderSet.has(path)){
        const details=document.createElement("details");details.dataset.path=path;details.open=open.has(path)||activeFilename.startsWith(path+"/");
        const summary=document.createElement("summary");summary.textContent="▱ "+path.split("/").at(-1);summary.title="Drop on the folder to move inside; use the edge line to reorder";
        summary.addEventListener("click",()=>{selectedProjectPath=path;selectedProjectFolder=true;});
        summary.addEventListener("contextmenu",event=>{event.preventDefault();event.stopPropagation();selectedProjectPath=path;selectedProjectFolder=true;showExplorerContextMenu(event,{path,isFolder:true});});
        summary.addEventListener("keydown",event=>{
          if(event.key==="ContextMenu"||(event.shiftKey&&event.key==="F10")){
            event.preventDefault();const rect=summary.getBoundingClientRect();selectedProjectPath=path;selectedProjectFolder=true;
            showExplorerContextMenu({clientX:rect.left+18,clientY:rect.top+18},{path,isFolder:true});
          }
        });
        bindExplorerDrag(summary,path,true);bindExplorerItemDrop(summary,path,true);
        const nested=document.createElement("div");details.append(summary,nested);children(nested,path);box.append(details);
      }else if(workspaceFiles[path]){
        const button=document.createElement("button");button.type="button";button.className="pg-file";button.setAttribute("aria-current",String(path===activeFilename));button.title=path;
        const icon=document.createElement("span");icon.textContent=path.endsWith(".java")?"J":path.endsWith(".py")?"Py":path.endsWith(".html")?"◇":"·";
        const label=document.createElement("span");label.textContent=path.split("/").at(-1);button.append(icon,label);button.onclick=()=>switchTab(path);
        button.addEventListener("contextmenu",event=>{event.preventDefault();event.stopPropagation();selectedProjectPath=path;selectedProjectFolder=false;showExplorerContextMenu(event,{path,isFolder:false});});
        button.addEventListener("keydown",event=>{
          if(event.key==="ContextMenu"||(event.shiftKey&&event.key==="F10")){
            event.preventDefault();const rect=button.getBoundingClientRect();selectedProjectPath=path;selectedProjectFolder=false;
            showExplorerContextMenu({clientX:rect.left+18,clientY:rect.top+18},{path,isFolder:false});
          }
        });
        bindExplorerDrag(button,path,false);bindExplorerItemDrop(button,path,false);box.append(button);
      }
    }
  }
  children(tree);
  const count=document.getElementById("projectFileCount");if(count)count.textContent=fileOrder.length+" files · "+folders.length+" folders";
}
function newFolder(){
  const selectedParent=selectedProjectPath&&!selectedProjectFolder?projectParent(selectedProjectPath):"";
  const base=selectedProjectFolder?selectedProjectPath:selectedParent;
  const raw=prompt("New folder path:",base?base+"/":"src");if(!raw)return;
  try{const path=projectPath(raw);if(workspaceFiles[path])throw Error("A file already uses that path.");if(workspaceFolders.length>=100)throw Error("Use up to 100 folders per workspace.");workspaceFolders=[...new Set([...workspaceFolders,path])];projectOrder=normalizedProjectOrder([...projectOrder,path]);selectedProjectPath=path;selectedProjectFolder=true;renderFileTree();triggerAutoSave();}catch(error){alert(error.message);}
}
function renameSelection(){
  if(!selectedProjectPath)return showSaveStatus("Select a file or folder first.");
  if(!selectedProjectFolder)return window.renameFile(selectedProjectPath);
  const old=selectedProjectPath,raw=prompt("New folder path:",old);if(!raw||raw===old)return;
  try{
    const target=projectPath(raw);if(target.startsWith(old+"/"))throw Error("Move a folder outside itself.");
    const state=currentState(),mapping=p=>p===old?target:p.startsWith(old+"/")?target+p.slice(old.length):p;
    const names=state.fileOrder.map(mapping);if(new Set(names).size!==names.length||workspaceFiles[target]||workspaceFolders.includes(target))throw Error("That destination already exists.");
    const files=Object.fromEntries(Object.entries(state.files).map(([p,v])=>[mapping(p),v]));
    createWorkspace(currentLang,files,names,mapping(activeFilename),workspaceFolders.map(mapping),projectOrder.map(mapping));triggerAutoSave();
  }catch(error){alert(error.message);}
}
function deleteSelection(){
  if(!selectedProjectPath)return;
  if(!selectedProjectFolder)return window.deleteFile(selectedProjectPath);
  const path=selectedProjectPath,names=fileOrder.filter(p=>!p.startsWith(path+"/"));
  if(!names.length)return alert("Keep at least one file in this project.");
  if(!confirm("Delete folder "+path+" and its files?"))return;
  const state=currentState(),files=Object.fromEntries(names.map(p=>[p,state.files[p]]));
  createWorkspace(currentLang,files,names,names.includes(activeFilename)?activeFilename:names[0],workspaceFolders.filter(p=>p!==path&&!p.startsWith(path+"/")),projectOrder.filter(p=>p!==path&&!p.startsWith(path+"/")));triggerAutoSave();
}

function hideExplorerContextMenu(){
  const menu=document.getElementById("explorerContextMenu");if(menu)menu.classList.add("hidden");
}
function showExplorerContextMenu(event,{path="",isFolder=false,root=false}={}){
  const menu=document.getElementById("explorerContextMenu");if(!menu)return;
  menu.dataset.path=path;menu.dataset.folder=String(isFolder);menu.dataset.root=String(root);
  const open=menu.querySelector('[data-explorer-action="open"]');
  const rename=menu.querySelector('[data-explorer-action="rename"]');
  const del=menu.querySelector('[data-explorer-action="delete"]');
  open?.classList.toggle("hidden",root||isFolder);
  rename?.classList.toggle("hidden",root);
  del?.classList.toggle("hidden",root);
  menu.classList.remove("hidden");
  const pad=8,rect=menu.getBoundingClientRect();
  let left=event.clientX,top=event.clientY;
  if(left+rect.width>innerWidth-pad)left=Math.max(pad,innerWidth-rect.width-pad);
  if(top+rect.height>innerHeight-pad)top=Math.max(pad,innerHeight-rect.height-pad);
  menu.style.left=left+"px";menu.style.top=top+"px";
  menu.querySelector("button:not(.hidden)")?.focus();
}
function handleExplorerContextAction(action){
  const menu=document.getElementById("explorerContextMenu");if(!menu)return;
  const root=menu.dataset.root==="true",path=menu.dataset.path||"",isFolder=menu.dataset.folder==="true";
  selectedProjectPath=path;selectedProjectFolder=root||isFolder;
  hideExplorerContextMenu();
  if(action==="open"&&path&&!isFolder)return switchTab(path);
  if(action==="new-file")return window.promptNewFile();
  if(action==="new-folder")return newFolder();
  if(action==="rename")return renameSelection();
  if(action==="delete")return deleteSelection();
}

function attachTabEvents() {
  const container = document.getElementById("fileTabsContainer");
  if (!container) return;

  container.querySelectorAll(".tab-element").forEach((tab) => {
    const filename = tab.getAttribute("data-filename");
    const index = parseInt(tab.getAttribute("data-index"));

    tab.addEventListener("click", () => switchTab(filename));

    // Drag & Drop
    tab.addEventListener("dragstart", (e) => {
      draggedTabIndex = index;
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => tab.classList.add("opacity-50"), 0);
    });

    tab.addEventListener("dragover", (e) => {
      e.preventDefault();
      tab.classList.add("bg-slate-600");
    });

    tab.addEventListener("dragleave", () =>
      tab.classList.remove("bg-slate-600"),
    );

    tab.addEventListener("drop", (e) => {
      e.preventDefault();
      tab.classList.remove("bg-slate-600");
      const targetIndex = index;

      if (draggedTabIndex !== -1 && draggedTabIndex !== targetIndex) {
        const movedItem = fileOrder.splice(draggedTabIndex, 1)[0];
        fileOrder.splice(targetIndex, 0, movedItem);
        renderTabs();
        triggerAutoSave();
      }
    });

    tab.addEventListener("dragend", () => {
      tab.classList.remove("opacity-50");
      draggedTabIndex = -1;
    });
  });
}

// ==========================================
// 4. STORAGE, ZIP, & SNAPSHOTS
// ==========================================
let autoSaveTimeout;
let workspaceDirty = false;
let localSaveFailed = false;
function ownerUid() {
  return loadedOwnerUid;
}
function currentState() {
  const files = {};
  for (const [name,file] of Object.entries(workspaceFiles))
    files[name] = file.model.getValue();
  return { lang:currentLang, files, fileOrder:[...fileOrder],
    activeFilename, folders:[...workspaceFolders], projectOrder:[...normalizedProjectOrder(projectOrder)], savedAt:new Date().toISOString() };
}
function showSaveStatus(text,failed=false) {
  const indicator=document.getElementById("autoSaveIndicator");
  if(!indicator)return;
  indicator.textContent=text;
  indicator.title=text;
  indicator.dataset.tone=failed?"error":"info";
  indicator.classList.remove("opacity-0","text-rose-400","text-emerald-400","text-slate-400");
  indicator.classList.add(failed?"text-rose-400":"text-slate-400");
}
function persistWorkspace(){
  clearTimeout(autoSaveTimeout);
  autoSaveTimeout=null;
  const uid=ownerUid();
  if(!uid || !Object.keys(workspaceFiles).length) return false;
  try{
    const state=currentState();
    if(practiceMode){
      if(!practiceTransfer)return false;
      practiceTransfer.scratch={lang:state.lang,files:state.files,fileOrder:state.fileOrder,
        activeFilename:state.activeFilename,folders:state.folders,projectOrder:state.projectOrder};
      sessionStorage.setItem(practiceBridgeKey(uid),JSON.stringify(practiceTransfer));
      workspaceDirty=false;
      localSaveFailed=false;
      showSaveStatus("Practice scratch saved in this tab");
      return true;
    }
    if(typeof projectStudio!=="undefined"&&projectStudio?.getActiveProject()){
      projectStudio.saveState(state);
      // The language preference is optional. A full/blocked device store must
      // not hide the fact that the current Studio snapshot is already queued
      // for school-cloud persistence.
      try{localStorage.setItem(playgroundLanguageKey(uid),currentLang);}
      catch(error){console.warn("Studio language preference unavailable",error);}
    }else{
      localStorage.setItem(playgroundWorkspaceKey(uid,currentLang),JSON.stringify(state));
      localStorage.setItem(playgroundLanguageKey(uid),currentLang);
    }
    workspaceDirty=false;
    localSaveFailed=false;
    if(typeof projectStudio==="undefined"||!projectStudio?.getActiveProject()||guestMode)showSaveStatus("Saved on this device");
    return true;
  }catch(error){
    console.error("Workspace save failed:",error);
    localSaveFailed=true;
    showSaveStatus("Not saved — storage unavailable or full",true);
    return false;
  }
}
let formattingStudioFile=false;
async function formatCurrentStudioFile(){
  const model=editorInstance?.getModel(),button=document.getElementById("formatBtn");
  if(!model||formattingStudioFile)return;
  const readOnly=()=>editorInstance.getOption(monaco.editor.EditorOption.readOnly)||Boolean(studioRuntimeIntegration?.locked?.()||executionController||cheerpjClient);
  if(readOnly()){alert("The editor is locked while this execution or snapshot is active.");return;}
  const language=model.getLanguageId(),before=model.getValue(),version=model.getVersionId();
  if(!before.trim())return;
  formattingStudioFile=true;
  const label=button?.textContent;
  if(button){button.disabled=true;button.textContent="Formatting…";}
  try{
    if(language==="java"){
      const options=model.getOptions(),formatted=formatJavaSource(before,{tabSize:options.tabSize,insertSpaces:options.insertSpaces});
      if(formatted===before){if(button)button.title="Already formatted · Shift+Alt+F";return;}
      if(readOnly()||editorInstance.getModel()!==model||model.getVersionId()!==version)throw Error("The active file changed. Format it again.");
      editorInstance.pushUndoStop();
      editorInstance.executeEdits("adminerva.format",[{range:model.getFullModelRange(),text:formatted,forceMoveMarkers:true}]);
      editorInstance.pushUndoStop();
    }else{
      const action=editorInstance.getAction("editor.action.formatDocument");
      if(!action?.isSupported())throw Error("A document formatter is not available for "+language+". Your code was left unchanged.");
      await action.run();
      if(editorInstance.getModel()!==model||model.isDisposed())return;
    }
    if(model.getValue()!==before){
      if(!persistWorkspace())throw Error("The formatting was applied, but the project could not be saved. Your editor still contains the changes.");
    }else if(button)button.title="No formatting changes · Shift+Alt+F";
    editorInstance.focus();
  }catch(error){
    console.warn("Studio formatting:",error);
    alert(error?.message||"Formatting could not finish. Check the source syntax and try again.");
  }finally{
    formattingStudioFile=false;
    if(button){button.disabled=false;button.textContent=label||"Format";}
  }
}
function triggerAutoSave(){
  clearTimeout(autoSaveTimeout);
  workspaceDirty=true;
  const indicator=document.getElementById("autoSaveIndicator");
  if(indicator)showSaveStatus(projectStudio?.getActiveProject()&&!guestMode?"Saving changes…":"Saving locally…");
  autoSaveTimeout=setTimeout(persistWorkspace,1000);
}
window.addEventListener("pagehide",()=>{
  if (workspaceDirty || autoSaveTimeout) persistWorkspace();
  void projectStudio?.flushCloudSaves?.();
});
window.addEventListener("beforeunload",event=>{
  if (!localSaveFailed && !(projectStudio?.hasPendingCloudSaves?.()) && !(workspaceDirty&&projectStudio?.getActiveProject()&&!guestMode)) return;
  event.preventDefault();
  event.returnValue="";
});

function loadLocalWorkspace(lang) {
  const uid=ownerUid();
  if(!uid) return false;
  let preferred=lang||(guestMode?"web":"java");try{preferred=lang||localStorage.getItem(playgroundLanguageKey(uid))||preferred;}catch{}
  const chosen=PLAYGROUND_LANGUAGES.includes(preferred)?preferred:"java";
  const saved=readPlaygroundDraft(localStorage,uid,chosen);
  createWorkspace(chosen,saved?.files,saved?.fileOrder,saved?.activeFilename,saved?.folders,saved?.projectOrder);
  workspaceDirty=false;
  localSaveFailed=false;
  showSaveStatus(saved?"Local draft loaded":"New workspace (not saved yet)");
  return true;
}

// Submission captures a saved, named project and a separate snapshot of
// the live editor. An unsaved scratch file is never submitted silently.
window.adminervaStudioActiveBinding=()=>{
  const project=projectStudio?.getActiveProject?.();
  return !guestMode&&!practiceMode&&project?{projectId:project.id,assessment:project.assessment||null,policyPending:examPolicyPending}:null;
};
window.adminervaStudioSubmissionState=({persist=true}={})=>{
  if(guestMode||practiceMode)throw Error("Sign in and open a named project. Practice experiments cannot be submitted.");
  if(examPolicyPending||examSessionClosing||examMonitorPaused)throw Error('Assessment access is not verified. Reopen from My Assessments.');
  const project=projectStudio?.getActiveProject();
  if(!project)throw Error("Open an Adminerva Studio project before submitting.");
  if(persist&&!persistWorkspace())throw Error("Your latest edits could not be saved locally. Export a ZIP and check storage before submitting.");
  return {project:projectStudio.getActiveProject(),state:currentState()};
};
window.adminervaFlushStudioSubmission=async expectedProjectId=>{
  const project=projectStudio?.getActiveProject();
  if(!project||project.id!==expectedProjectId)
    throw Error("The active project changed before submission. Reopen the assigned project.");
  if(!persistWorkspace())
    throw Error("The current code could not be saved on this device. Export a ZIP before leaving.");
  const confirmed=await projectStudio.flushCloudSaves({projectId:expectedProjectId});
  if(!confirmed)
    throw Error("Your latest project was not confirmed in school cloud storage. Submission was stopped to protect your code. Reconnect and try Save before submitting.");
  if(projectStudio.getActiveProject()?.id!==expectedProjectId)throw Error('The active project changed. Submission cancelled.');
  const saved=projectStudio.confirmedSchoolRevision(expectedProjectId);
  if(!saved)throw Error("The exact school project revision is not confirmed. Reconnect and try Save before submitting.");
  return saved;
};
window.adminervaImportLegacyPlayground = function () {
  if(examRestrictionsActive())return alert("Importing older code is disabled in this practical exam.");
  const uid=ownerUid();
  if(!uid) return alert("Sign in before importing code.");
  let state;
  try { state=JSON.parse(localStorage.getItem("Adminerva_Playground_Workspace")||"null"); }
  catch { return alert("Older browser draft is damaged and cannot be imported."); }
  if(!validPlaygroundState(state)) return alert("No valid older browser draft is available.");
  if(!confirm("This older browser draft is NOT linked to a student account. On a shared device it might belong to someone else. Import it only if it is yours. Continue?"))return;
  if(!persistWorkspace())return alert("Current draft cannot be saved. Export ZIP before importing.");
  if(!window.adminervaRestorePlayground(state))return alert("Import failed. Export ZIP before trying again.");
  showSaveStatus("Older draft imported into your private local workspace");
};


// Export remains a recovery operation even in the existing practical exam UI.
 // This snapshot guard prevents a pending OS dialog from crossing contexts.
function captureZipExportScope(){
  const uid=ownerUid(),school=guestMode?null:v4StudioBridgeState().school;
  if(!uid||(auth.currentUser?.uid||(guestMode?"public-visitor-v1":null))!==uid||
     (school?.uid&&school.uid!==uid))return null;
  return {uid,schoolId:school?.schoolId||"",studio:projectStudio,projectId:projectStudio?.getActiveProject?.()?.id||null,
    assessmentId:activeAssessmentId(),practice:practiceMode,policy:zipExportPolicyKey,epoch:zipExportEpoch};
}
function zipExportScopeCurrent(scope){
  const current=captureZipExportScope();
  return Boolean(scope&&current&&Object.keys(scope).every(key=>scope[key]===current[key]));
}
let zipExportBusy=false;
async function exportZIP() {
  const btn = document.getElementById("exportZipBtn"),scope=captureZipExportScope();
  if (!btn||!scope||zipExportBusy) return;
  const label=btn.innerHTML;
  const native=!guestMode&&["android","ios"].includes(window.adminervaClient?.kind)?window.adminervaClient:null;
  zipExportBusy=true;
  btn.textContent = "Packing...";
  try {
    if(native&&(native.protocol!==1||native.accountUid!==scope.uid||typeof native.saveStudioZip!=="function"))
      throw Error("ZIP export is unavailable in this app build. Use Adminerva in your browser.");
    const zip = new JSZip();
    workspaceFolders.forEach(folder=>zip.folder(folder));
    for (const [name, file] of Object.entries(workspaceFiles)) {
      zip.file(name, file.model.getValue());
    }
    const activeProject=projectStudio?.getActiveProject?.();
    if(activeProject){
      zip.file("adminerva-project.json",JSON.stringify({
        format:"adminerva-project-bundle",
        version:1,
        title:activeProject.title,
        template:activeProject.template,
        lang:activeProject.lang,
        config:activeProject.config,
        database:activeProject.database,
        design:activeProject.design,
        entry:activeFilename
      },null,2));
    }
    const projectName=activeProject?.title||"Adminerva Project";
    const safeName=String(projectName).replace(/[^a-z0-9._-]+/gi,"_").replace(/^[._]+|[._]+$/g,"").slice(0,80)||"Adminerva_Project";
    const name=safeName+".zip";
    if(native){
      const data=await zip.generateAsync({type:"base64",compression:"DEFLATE"});
      if(!zipExportScopeCurrent(scope))return;
      if(data.length>4000000)throw Error("This ZIP exceeds the 3 MB native export limit. Use Adminerva in your browser.");
      btn.textContent="Choose save location…";
      const result=await native.saveStudioZip(name,data,()=>zipExportScopeCurrent(scope));
      if(!zipExportScopeCurrent(scope)||result?.state==="canceled")return;
      if(result?.state!=="saved")throw Error("ZIP save was not confirmed. Check the selected location for an incomplete file before retrying.");
      return;
    }
    const blob = await zip.generateAsync({ type: "blob" });
    if(!zipExportScopeCurrent(scope))return;
    const url = URL.createObjectURL(blob);
    try{
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
    }finally{URL.revokeObjectURL(url);}
  } catch (e) {
    if(zipExportScopeCurrent(scope))alert(e.message||"Failed to export ZIP.");
  }finally{
    zipExportBusy=false;
    btn.innerHTML=label;
  }
}

// Expose only an in-memory snapshot to the authenticated cloud backup module.
window.adminervaPlaygroundState=function(){
  if(practiceMode||!ownerUid()||(auth.currentUser?.uid||(guestMode?"public-visitor-v1":null))!==ownerUid())return null;
  const state=currentState();
  return {lang:state.lang,files:state.files,fileOrder:state.fileOrder,
    activeFilename:state.activeFilename,folders:state.folders,projectOrder:state.projectOrder};
};
window.adminervaRestorePlayground=function(state){
  if(practiceMode||examRestrictionsActive())return false;
  if((auth.currentUser?.uid||(guestMode?"public-visitor-v1":null))!==ownerUid())return false;
  if(!validPlaygroundState(state))return false;
  const uid=ownerUid();
  if(!uid || !persistWorkspace())return false;
  try{
    const activeProject=typeof projectStudio!=="undefined"?projectStudio?.getActiveProject():null;
    if(activeProject){
      const limits=projectStudio.getLimits?.()||{};
      if(Object.keys(state.files||{}).length>(limits.maxFiles||100))throw Error("Imported project exceeds the file limit.");
      const undoKey="Adminerva_Code_Project_Undo_v1_"+uid+"_"+activeProject.id;
      localStorage.setItem(undoKey,JSON.stringify(currentState()));
      createWorkspace(state.lang,state.files,state.fileOrder,state.activeFilename,state.folders,state.projectOrder);
      projectStudio.saveState(currentState());
      workspaceDirty=false;localSaveFailed=false;
      showSaveStatus(guestMode?"Imported into local guest project":"Imported into project · autosave on");
      return true;
    }
    const target=playgroundWorkspaceKey(uid,state.lang);
    const previous=localStorage.getItem(target);
    if(previous) localStorage.setItem(playgroundUndoKey(uid,state.lang),previous);
    const next={...state,savedAt:new Date().toISOString()};
    localStorage.setItem(target,JSON.stringify(next));
    localStorage.setItem(playgroundLanguageKey(uid),state.lang);
    createWorkspace(state.lang,state.files,state.fileOrder,state.activeFilename,state.folders,state.projectOrder);
    workspaceDirty=false;
    localSaveFailed=false;
    showSaveStatus("Restored and saved on this device");
    return true;
  }catch(error){
    console.error("Could not restore workspace:",error);
    showSaveStatus("Restore failed — storage unavailable or full",true);
    return false;
  }
};
window.adminervaUndoPlaygroundRestore=function(){
  if(examRestrictionsActive())return alert("Restoring older code is disabled in this practical exam.");
  const uid=ownerUid();
  if(!uid)return;
  const activeProject=typeof projectStudio!=="undefined"?projectStudio?.getActiveProject():null;
  const raw=activeProject?localStorage.getItem("Adminerva_Code_Project_Undo_v1_"+uid+"_"+activeProject.id):localStorage.getItem(playgroundUndoKey(uid,currentLang));
  let previous=null;
  try{previous=JSON.parse(raw||"null")}catch{}
  if(!validPlaygroundState(previous)){
    alert("No previous local draft for this language.");
    return;
  }
  if(!confirm("Replace the current editor with the draft saved before the last restore?"))return;
  if(!window.adminervaRestorePlayground(previous))
    alert("Recovery failed. Try exporting your workspace as ZIP first.");
};

async function shareSnapshot() {
  if(examRestrictionsActive())return alert('Sharing is unavailable during this examination.');
  const btn = document.getElementById("snapshotBtn");
  if (!btn) return;
  btn.textContent = "Generating...";
  const state = {
    lang: currentLang,
    files: {},
    fileOrder: fileOrder,
    folders: [...workspaceFolders],
    projectOrder: [...normalizedProjectOrder(projectOrder)],
    timestamp: new Date().toISOString(),
    ownerUid: ownerUid() || "",
    visibility: "link",
  };
  for (const [name, file] of Object.entries(workspaceFiles))
    state.files[name] = file.model.getValue();

  try {
    if (!auth.currentUser || auth.currentUser.uid!==ownerUid()) throw Error("Sign in before sharing.");
    if (!validPlaygroundState(state)) throw Error("Add at least one valid file before sharing.");
    const docRef = await addDoc(collection(db, "playground_snapshots"), state);
    const link = `${window.location.origin}${window.location.pathname}?id=${docRef.id}`;
    try {
      await navigator.clipboard.writeText(link);
      btn.innerHTML = "Link copied";
    } catch (error) {
      prompt("Copy this snapshot link:", link);
      btn.innerHTML = "Snapshot created";
    }
  } catch (error) {
    btn.innerHTML = `❌ Error`;
  }
  setTimeout(() => (btn.innerHTML = `🔗 Share Snapshot`), 3000);
}

async function loadSnapshot(id) {
  try {
    const docSnap = await getDoc(doc(db, "playground_snapshots", id));
    if (docSnap.exists()) {
      const data = docSnap.data();
      if (!validPlaygroundState(data)) throw Error("Shared snapshot is incomplete.");
      if (confirm("Import this shared snapshot into your workspace? Your previous local draft will be kept as a recoverable copy.")) {
        // Load the student's existing local draft first so a shared link
        // never silently overwrites their current account's work.
        loadLocalWorkspace();
        if (!window.adminervaRestorePlayground(data))
          alert("Snapshot import failed. Your existing workspace was kept.");
      } else {
        loadLocalWorkspace();
      }
      window.history.replaceState({}, document.title, window.location.pathname);
    } else {
      alert("Snapshot not found.");
      loadLocalWorkspace();
    }
  } catch (error) {
    alert("Error loading snapshot: " + error.message);
    loadLocalWorkspace();
  }
}

// ==========================================
// 5. EXECUTION ENGINE & DIAGNOSTICS
// ==========================================
function compilerEntry(){
  return chooseCompilerEntry({
    language:currentLang,defaultFile:languageConfig[currentLang].defaultFile,
    activeFilename,fileOrder,files:currentState().files
  });
}
async function executionPayload(options={}){
  const entry=compilerEntry();if(!entry)throw Error('Add a '+languageConfig[currentLang].defaultFile+' entry file before running.');
  const desktopBundle=currentLang==='java'&&options.desktopBundle===true;
  const stdin=document.getElementById('stdinInput')?.value||'';
  if(!desktopBundle&&fileOrder.length===1&&!entry.includes('/'))return {language_id:languageConfig[currentLang].judge0Id,source_code:workspaceFiles[entry].model.getValue(),stdin,cpu_time_limit:5,wall_time_limit:10};
  if(workspaceFiles.compile||workspaceFiles.run)throw Error('The compiler reserves root files named compile and run. Rename those files before running this project.');
  const quote=text=>"'"+text.replace(/'/g,"'\"'\"'")+"'";
  const files=currentState().files,zip=new JSZip();
  for(const [path,content] of Object.entries(files))zip.file(path,content);
  let compile='',run='';
  if(currentLang==='java'){
    const javaFiles=fileOrder.filter(path=>path.endsWith('.java'));
    const source=files[entry],pkg=source.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1];
    const main=(pkg?pkg+'.':'')+entry.split('/').at(-1).replace(/\.java$/,'');
    if(desktopBundle){
      compile='rm -rf .adminerva-classes adminerva-app.jar\nmkdir -p .adminerva-classes\njavac -d .adminerva-classes '+javaFiles.map(quote).join(' ')+'\njar cfe adminerva-app.jar '+quote(main)+' -C .adminerva-classes .';
      run="base64 adminerva-app.jar | tr -d '\\n'";
    }else{
      compile='javac -d . '+javaFiles.map(quote).join(' ');
      run='java '+quote(main);
    }
  }else if(currentLang==='python')run='export PYTHONPATH=".:\$'+'{PYTHONPATH:-}"\npython3 '+quote(entry);
  else if(currentLang==='cpp')compile='g++ -std=c++17 -O0 -I . -I '+quote(entry.split('/').slice(0,-1).join('/')||'.')+' '+fileOrder.filter(path=>/\.(cpp|cc|cxx)$/.test(path)).map(quote).join(' ')+' -o adminerva-program',run='./adminerva-program';
  else if(currentLang==='csharp')compile='mcs -out:adminerva-program.exe '+fileOrder.filter(path=>path.endsWith('.cs')).map(quote).join(' '),run='mono adminerva-program.exe';
  else if(currentLang==='dart')run='dart '+quote(entry);
  zip.file('compile','#!/bin/bash\nset -e\n'+(compile||'true')+'\n');zip.file('run','#!/bin/bash\nset -e\n'+run+'\n');
  return {language_id:89,additional_files:await zip.generateAsync({type:'base64'}),stdin:desktopBundle?'':stdin,cpu_time_limit:desktopBundle?10:5,wall_time_limit:desktopBundle?20:10};
}

function isJavaDesktopMode(){return currentLang==='java'&&javaRunMode==='desktop';}

function javaDesktopRunnerDocument(){
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<style>html,body,#display{width:100%;height:100%;margin:0;overflow:hidden;background:#0f172a}body{font-family:Inter,system-ui,sans-serif}#boot{height:100%;display:grid;place-items:center;color:#a5f3fc;font-size:14px;padding:24px;text-align:center;box-sizing:border-box}</style></head>'+
    '<body><div id="display"><div id="boot">Loading the Java desktop runtime…</div></div>'+
    '<script src="https://cjrtnc.leaningtech.com/4.3/loader.js"><\/script>'+
    '<script>(function(){let runId="";const send=function(type,message){parent.postMessage({channel:"adminerva-java-desktop",runId:runId,type:type,message:String(message||"")},"*");};window.addEventListener("message",async function(event){const data=event.data||{};if(data.type!=="adminerva-java-run"||!data.jarBase64)return;runId=String(data.runId||"");try{send("status","Starting Java 17 desktop runtime…");await cheerpjInit({version:17,status:"none",clipboardMode:"java"});const boot=document.getElementById("boot");if(boot)boot.remove();cheerpjCreateDisplay(-1,-1,document.getElementById("display"));const raw=atob(data.jarBase64);const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);cheerpOSAddStringFile("/str/adminerva-app.jar",bytes);send("started","Desktop application is starting…");const code=await cheerpjRunJar("/str/adminerva-app.jar");send("finished","Application exited"+(typeof code==="number"?" with code "+code:"."));}catch(error){send("error",error&&error.message?error.message:String(error));}},{once:true});})();<\/script></body></html>';
}

function launchJavaDesktop(jarBase64){
  const frame=document.getElementById('javaDesktopFrame');
  if(!frame)throw Error('Desktop preview is unavailable on this page.');
  const status=document.getElementById('javaDesktopStatus');
  const runId=String(++desktopRunSequence);
  frame.dataset.runId=runId;
  if(status)status.textContent='Loading Java desktop runtime…';
  document.getElementById('stopDesktopBtn')?.classList.remove('hidden');
  frame.onload=()=>{
    if(frame.dataset.runId!==runId)return;
    frame.contentWindow?.postMessage({type:'adminerva-java-run',runId,jarBase64},'*');
  };
  frame.removeAttribute('src');
  frame.srcdoc=javaDesktopRunnerDocument();
}

function stopJavaDesktop(quiet=false){
  desktopRunSequence++;
  const frame=document.getElementById('javaDesktopFrame');
  if(frame){
    frame.onload=null;
    frame.dataset.runId='';
    frame.removeAttribute('srcdoc');
    frame.src='about:blank';
  }
  document.getElementById('stopDesktopBtn')?.classList.add('hidden');
  const status=document.getElementById('javaDesktopStatus');
  if(status)status.textContent='Desktop preview stopped. Run the project to launch it again.';
  if(!quiet){
    const consoleOut=document.getElementById('consoleOutput');
    if(consoleOut)consoleOut.textContent+='\\nDesktop application stopped.';
  }
}

function setupJavaDesktopHook(){
  window.addEventListener('message',event=>{
    const frame=document.getElementById('javaDesktopFrame'),data=event.data||{};
    if(!frame||event.source!==frame.contentWindow||data.channel!=='adminerva-java-desktop'||String(data.runId||'')!==String(frame.dataset.runId||''))return;
    const status=document.getElementById('javaDesktopStatus'),consoleOut=document.getElementById('consoleOutput');
    if(data.type==='status'||data.type==='started'){
      if(status)status.textContent=data.message||'Starting desktop application…';
    }else if(data.type==='finished'){
      if(status)status.textContent=data.message||'Desktop application finished.';
      document.getElementById('stopDesktopBtn')?.classList.add('hidden');
      if(consoleOut)consoleOut.textContent+='\\n'+(data.message||'Desktop application finished.');
    }else if(data.type==='error'){
      const message='Desktop runtime error: '+(data.message||'Unknown error');
      if(status)status.textContent=message;
      if(consoleOut)consoleOut.textContent+='\\n'+message+'\\nTry Console mode if this program does not create a Swing/AWT window.';
      document.getElementById('stopDesktopBtn')?.classList.add('hidden');
    }
  });
}

function activateOutputTab(name){
  const items=[
    {name:'console',tab:'consoleTab',panel:'consoleOutput'},
    {name:'web',tab:'previewTab',panel:'webPreviewContainer'},
    {name:'desktop',tab:'desktopTab',panel:'javaDesktopPreviewContainer'}
  ];
  for(const item of items){
    const tab=document.getElementById(item.tab),panel=document.getElementById(item.panel),active=item.name===name;
    panel?.classList.toggle('hidden',!active);
    if(item.name==='desktop')panel?.classList.toggle('flex',active);
    tab?.classList.toggle('text-cyan-400',active);
    tab?.classList.toggle('border-cyan-400',active);
    tab?.classList.toggle('text-slate-500',!active);
    tab?.classList.toggle('border-transparent',!active);
  }
}

function updateStudioTerminalStatus(state='ready',label=null){
  const status=document.getElementById('studioTerminalStatus');
  if(status){
    const names={ready:'Ready',running:'Running…',waiting:'Input needed',finished:'Finished',error:'Error',cancelled:'Cancelled'};
    status.textContent=label||names[state]||state;
    status.dataset.state=state;
  }
}
function updateStudioTerminalPrompt(stdout=''){
  const prompt=document.getElementById('studioTerminalPrompt');
  if(!prompt)return;
  const lines=String(stdout).trimEnd().split(/\r?\n/);
  const lastLine=lines.at(-1)?.trim()||'Input';
  prompt.textContent=lastLine.length>44?'…'+lastLine.slice(-41):lastLine;
  prompt.title=lastLine;
}

function consoleInputExhausted(errorText){
  const text=String(errorText||'');
  if(currentLang==='java')return /java\.util\.NoSuchElementException/.test(text)&&/java\.util\.Scanner/.test(text);
  if(currentLang==='python')return /EOFError:\s*EOF when reading a line/i.test(text);
  return false;
}


function currentBrowserJavaAccess({runnerReady=CHEERPJ_STUDIO_ENABLED}={}){
  const project=projectStudio?.getActiveProject?.(),assessmentId=activeAssessmentId()||examLinkId||"";
  const bound=verifiedLaunchContext?.assessmentId===assessmentId?verifiedLaunchContext:null;
  const context=assessmentId&&assessmentId===examLinkId?window.adminervaStudioAssessmentContext:null;
  return ordinaryJavaAccess({
    runnerReady,guest:guestMode,assessmentId,
    examPolicyPending,examRestricted:examSessionClosing||examMonitorPaused,
    verifiedAssessment:bound,assessmentContext:context,projectAssessment:project?.assessment,verifiedExamSession:verifiedBrowserExamSession
  });
}
function isLiveBrowserJava(){
  return (javaEngine==='cheerpj'||browserTerminalSession)&&currentLang==='java'&&!isJavaDesktopMode()&&
    currentBrowserJavaAccess().enabled;
}
function browserJavaNotice(){
  const note=document.getElementById('studioBrowserJavaNotice');
  if(!note)return;
  const active=isLiveBrowserJava()||Boolean(cheerpjClient);
  note.classList.toggle('hidden',!active);
  note.textContent=!active?'':examLinkId?
    'Browser Java runs a copy of your current Java files for practice. Terminal input/output is not graded. Submit for assessment freezes your saved project revision; teacher grading follows the published rubric. Built with CheerpJ.':
    'Browser Java runs an isolated copy of your Java files. Changes made during a run apply only to the next run. Terminal input/output is not verified grading evidence. Built with CheerpJ.';
}
function browserJavaControls(active,acceptsInput=false){
  const run=document.getElementById('runBtn'),stop=document.getElementById('stopCheerpjBtn');
  const send=document.getElementById('sendStdinBtn'),input=document.getElementById('stdinLineInput');
  const engine=document.getElementById('javaEngineSelect'),mode=document.getElementById('javaRunMode');
  if(run)run.disabled=active;
  if(stop)stop.classList.toggle('hidden',!active);
  if(engine)engine.disabled=active;
  if(mode)mode.disabled=active;
  // In browser-live mode, sending a line without a live process must not
  // fall through into Judge0's batch-replay input workflow.
  const isBrowserSelected=(javaEngine==='cheerpj'||browserTerminalSession)&&currentLang==='java'&&!isJavaDesktopMode();
  const canSend=isBrowserSelected?active&&acceptsInput:!active||acceptsInput;
  if(send)send.disabled=!canSend;
  if(input){
    input.disabled=!canSend;
    input.placeholder=isLiveBrowserJava()&&!active?
      'Click Run to start live Java input':'Type a response and press Enter';
  }
}
function stopLiveBrowserJava(quiet=false){
  if(!cheerpjClient)return;
  const client=cheerpjClient;
  cheerpjClient=null;
  client.stop();
  browserJavaControls(false);
  updateStudioTerminalStatus('cancelled','Stopped');
  if(!quiet){
    const output=document.getElementById('consoleOutput');
    if(output)output.textContent+='\n[Browser Java stopped. Your project files are unchanged.]\n';
  }
}
function beginLiveBrowserJava({fallback=false,snapshot=null}={}){
  if(cheerpjClient||executionController||studioRuntimeIntegration?.locked())return;
  const output=document.getElementById('consoleOutput');
  if(!output)return;
  const access=currentBrowserJavaAccess();
  if(!access.enabled){
    output.textContent='Browser Java unavailable: '+access.reason+'\nChoose Standard (batch) to keep working.';
    updateStudioTerminalStatus('error');
    return;
  }
  const saved=persistWorkspace();
  const files=snapshot?.files||currentState().files,entry=snapshot?.entry||compilerEntry();
  browserTerminalSession=true;browserJavaNotice();
  batchWaitingStdout="";batchInputAnchors=[];const history=document.getElementById("stdinInput");const hadBatchInput=Boolean(history?.value);if(history)history.value="";
  document.getElementById('consoleTab')?.click();
  output.textContent=(fallback?'Cloud compiler unavailable · switched to Browser Java automatically\n':'Browser Java · interactive execution\n')+'Preparing a frozen copy of this Java project…\n'+(fallback&&hadBatchInput?'[Previous batch inputs are not replayed. Enter inputs again when prompted.]\n':'')+(saved?'':'[Workspace save unavailable; running the in-memory snapshot. Export your work before closing Studio.]\n');
  document.getElementById('stdinLineInput').value='';
  document.getElementById('stdinHistoryDisclosure')?.classList.add('hidden');
  browserJavaControls(true,false);
  updateStudioTerminalStatus('running','Starting Java…');
  try{
    clearTimeout(preparedJavaTimer);preparedJavaTimer=null;
    const warm=preparedJavaClient?.frame&&canPrepareJava()?preparedJavaClient:null;
    if(!warm)discardPreparedJava();else preparedJavaClient=null;
    const client=warm||new CheerpjStudioClient();
    client.onEvent=event=>{
        if(cheerpjClient!==client)return;
        const terminal=document.getElementById('consoleOutput');
        if(event.type==='status'){
          updateStudioTerminalStatus('running',event.state==='running'?'Java live':event.message||'Preparing Java…');
          browserJavaControls(true,event.state==='running');
          if(event.state==='running')document.getElementById('stdinLineInput')?.focus();
        }else if(event.type==='output'){
          if(!terminal)return;
          terminal.textContent=(terminal.textContent+event.text).slice(-150000);
          terminal.scrollTop=terminal.scrollHeight;
          updateStudioTerminalPrompt(terminal.textContent);
        }else if(event.type==='finished'){
          updateStudioTerminalStatus(event.compileFailed||event.code!==0?'error':'finished',
            event.compileFailed?'Compilation failed':'Finished');
          if(terminal)terminal.textContent+='\n[Java '+(event.compileFailed?'compilation': 'program')+
            ' exited'+(event.code===null?'':' with status '+event.code)+']\n';
          cheerpjClient=null;
          browserJavaControls(false);
          notePracticeExecution();
        }else if(event.type==='error'){
          updateStudioTerminalStatus('error');
          if(terminal)terminal.textContent+='\n[Browser Java error] '+event.message+'\n';
          cheerpjClient=null;
          browserJavaControls(false);
        }
      };
    cheerpjClient=client;
    client.start({files,entry});
  }catch(error){
    output.textContent+='\nCannot start Browser Java: '+error.message+'\n';
    cheerpjClient?.dispose();
    cheerpjClient=null;
    browserJavaControls(false);
    updateStudioTerminalStatus('error');
  }
}

function sendConsoleInputLine(){
  if(javaRoutePending)return;
  // Never reinterpret a Browser Java input as Judge0 batch replay, even if
  // a pilot entitlement changes while the terminal remains open.
  if((javaEngine==='cheerpj'||browserTerminalSession)&&currentLang==='java'&&!cheerpjClient)return;
  if(cheerpjClient){
    const input=document.getElementById('stdinLineInput');
    if(!input||!cheerpjClient.sendLine(input.value))return;
    const out=document.getElementById('consoleOutput');
    if(out){
      out.textContent=echoLiveInput(out.textContent,input.value);
      out.scrollTop=out.scrollHeight;
    }
    input.value='';
    input.focus();
    return;
  }
  if(studioRuntimeIntegration?.locked()&&!studioRuntimeIntegration?.hasSession())return;
  if(studioRuntimeIntegration?.hasSession()){
    studioRuntimeIntegration.sendLine();
    return;
  }
  if(executionController)return;
  const lineInput=document.getElementById('stdinLineInput'),history=document.getElementById('stdinInput');
  if(!lineInput||!history)return;
  const index=terminalHistoryLines(history.value).length;
  if(batchWaitingStdout)batchInputAnchors.push({index,before:batchWaitingStdout});
  const separator=history.value&&!history.value.endsWith('\n')?'\n':'';
  history.value+=separator+lineInput.value+'\n';
  lineInput.value='';
  void executeCode({terminalContinuation:true});
}

function clearConsoleInput(){
  if(cheerpjClient){
    const input=document.getElementById('stdinLineInput');if(input){input.value='';input.focus();}
    return;
  }
  const history=document.getElementById('stdinInput'),lineInput=document.getElementById('stdinLineInput');
  batchWaitingStdout='';
  batchInputAnchors=[];
  if(history)history.value='';
  if(lineInput){lineInput.value='';lineInput.focus();}
  updateStudioTerminalStatus('ready');
  updateStudioTerminalPrompt('');
  const cout=document.getElementById('consoleOutput');
  if(cout)cout.textContent='Input history cleared. Run the program to begin a new session.';
}

async function executeCode(options={}) {
  if(examSessionClosing||examMonitorPaused||examPolicyPending||javaRoutePending||cheerpjClient||executionController)return;
  const requestedBrowser=javaEngine==='cheerpj',requestedOwner=auth.currentUser?.uid,requestedProject=projectStudio?.getActiveProject?.()?.id||null,requestedAssessment=activeAssessmentId(),requestedLanguage=currentLang;
  if((!guestMode&&auth.currentUser?.uid!==requestedOwner)||requestedProject!==(projectStudio?.getActiveProject?.()?.id||null)||requestedAssessment!==activeAssessmentId()||requestedLanguage!==currentLang||javaRoutePending||cheerpjClient||executionController)return;
  if(requestedBrowser&&!currentBrowserJavaAccess().enabled){const terminal=document.getElementById('consoleOutput');if(terminal)terminal.textContent='Browser Java is no longer available for this task. Your project is unchanged. Select Standard (batch) to retry explicitly.';updateStudioTerminalStatus('error');return;}
  if(examSessionClosing||examMonitorPaused||examPolicyPending)return;
  if(document.getElementById('studioPanelCode')?.classList.contains('hidden')){
    projectStudio?.switchStudioView?.('code');
    if(document.getElementById('studioPanelCode')?.classList.contains('hidden'))return;
  }
  const browserAccess=currentBrowserJavaAccess();
  const boundTask=verifiedLaunchContext,projectBinding=projectStudio?.getActiveProject?.()?.assessment;
  const verifiedPersonalized=boundTask?.assessmentId===activeAssessmentId()&&
    (boundTask?.personalizedTask?.enabled===true||boundTask?.assessmentMode==='personalized'||projectBinding?.personalized===true);
  // Judge0 does not depend on a configured browser runner. Keep the verified task/session checks intact.
  const taskAccess=verifiedPersonalized?currentBrowserJavaAccess({runnerReady:true}):browserAccess;
  if(currentLang==='java'&&!isJavaDesktopMode()&&javaEngine==='auto'&&verifiedPersonalized&&!taskAccess.enabled&&!studioRuntimeIntegration?.enabled){
    document.getElementById('consoleTab')?.click();
    const terminal=document.getElementById('consoleOutput');
    if(terminal)terminal.textContent='Java execution: '+taskAccess.reason+' Your project is unchanged. Retry Run once the assignment is ready.';
    updateStudioTerminalStatus('error');return;
  }
  if(currentLang==='java'&&!isJavaDesktopMode()&&!studioRuntimeIntegration?.locked?.()&&preferredJavaRoute({
    eligible:browserAccess.enabled,engine:javaEngine,managedRuntime:studioRuntimeIntegration?.enabled,terminalContinuation:options?.terminalContinuation,cloudUnavailable:javaCloudCircuit.unavailable()
  })==='cheerpj'){
    beginLiveBrowserJava({fallback:javaEngine==='auto'});return;
  }
  if(javaEngine==='cheerpj'&&currentLang==='java'&&!isJavaDesktopMode()){
    const access=currentBrowserJavaAccess();
    if(!access.enabled){
      const output=document.getElementById('consoleOutput');
      if(output)output.textContent='Browser Java unavailable: '+access.reason+'\nSelect Standard (batch) to continue.';
      updateStudioTerminalStatus('error');
      return;
    }
    beginLiveBrowserJava();
    return;
  }
  if(studioRuntimeIntegration?.enabled&&currentLang==='java'&&!isJavaDesktopMode()){
    studioRuntimeIntegration.requestRun();
    return;
  }
  if(executionController)return;
  if(browserTerminalSession){browserTerminalSession=false;const history=document.getElementById("stdinInput");if(history)history.value="";document.getElementById("stdinHistoryDisclosure")?.classList.remove("hidden");browserJavaNotice();browserJavaControls(false);}
  const continuation=options?.terminalContinuation===true;
  if(!continuation){
    batchWaitingStdout='';
    batchInputAnchors=[];
  }
  const runBtn=document.getElementById('runBtn'),overlay=document.getElementById('executionOverlay'),consoleOut=document.getElementById('consoleOutput'),label=document.getElementById('executionStage'),sendInputBtn=document.getElementById('sendStdinBtn');
  const sequence=++executionSequence,controller=new AbortController(),entry=compilerEntry(),runLanguage=currentLang,desktopMode=isJavaDesktopMode(),runOwner=auth.currentUser?.uid||null;executionController=controller;
  const autoJava=runLanguage==='java'&&!desktopMode&&!guestMode&&javaEngine==='auto'&&browserAccess.enabled;
  const runProject=projectStudio?.getActiveProject?.()?.id||null,runAssessment=activeAssessmentId();
  const sourceSnapshot=autoJava?{files:currentState().files,entry}:null;
  const runInput=document.getElementById('stdinInput')?.value||'';
  let cloudAccepted=false,cloudAttempted=false,cloudFailure=null,switchToBrowser=false;
  const end=continuation?(()=>{}):(window.beginLoading?.(desktopMode?'Compiling Java desktop app…':'Running your code…')||(()=>{}));
  const start=Date.now();let stage=desktopMode?'Preparing desktop package':'Preparing project';
  const update=()=>{if(label)label.textContent=stage+' · '+Math.floor((Date.now()-start)/1000)+'s';};
  const clock=setInterval(update,500),timeout=setTimeout(()=>{stage='Compiler timed out';controller.abort();},45000);
  runBtn.disabled=true;if(sendInputBtn)sendInputBtn.disabled=true;
  updateStudioTerminalStatus('running');
  if(!continuation)overlay?.classList.remove('hidden');
  update();
  try{
    persistWorkspace();Object.values(workspaceFiles).forEach(file=>monaco.editor.setModelMarkers(file.model,'judge0',[]));
    if(currentLang==='web'){
      consoleOut.textContent='Local preview · no compiler queue\n\n';updateStudioTerminalStatus('finished','Preview');executeWebPreview();notePracticeExecution();return;
    }
    if(!continuation)consoleOut.textContent='';
    const payload=await executionPayload({desktopBundle:desktopMode});
    const request=async(url,options={})=>{
      let response;
      try{response=await fetch(url,{...options,signal:controller.signal});}
      catch(error){
        if(controller.signal.aborted)throw error;
        cloudFailure=javaCloudFailure({transport:true,accepted:cloudAccepted,continuation,hasInput:Boolean(runInput)});
        if(autoJava)throw Error('Judge0 connection unavailable.');
        if(!guestMode&&runOwner&&auth.currentUser?.uid===runOwner){
          compilerRelayOwner=runOwner;
          throw Error('Compiler connection unavailable. Click Run again to try Adminerva’s fallback connection.');
        }
        throw Error('Compiler connection unavailable. Check your connection and retry Run.');
      }
      if(!response.ok)cloudFailure=javaCloudFailure({status:response.status,accepted:cloudAccepted,continuation,hasInput:Boolean(runInput)});
      if(!response.ok)throw Error(response.status===429?'Compiler is busy. Please retry shortly.':response.status===401||response.status===403?'The compiler service is not accepting public requests. Export your project or try again later.':'Compiler service returned status '+response.status+'.');
      try{return await response.json();}catch(error){if(!controller.signal.aborted)cloudFailure=javaCloudFailure({transport:true,accepted:cloudAccepted,continuation,hasInput:Boolean(runInput)});throw error;}
    };
    let result;
    const school=(!autoJava&&!guestMode&&runOwner&&compilerRelayOwner===runOwner)?await currentV4StudioSchool():null;
    if(controller.signal.aborted||(!guestMode&&auth.currentUser?.uid!==runOwner))throw new DOMException('Cancelled','AbortError');
    if(school?.schoolId&&school.uid===runOwner){
      stage=desktopMode?'Building via fallback connection':'Running via fallback connection';update();
      // A cancelled browser call may finish remotely. Do not replay it.
      result=await new Promise((resolve,reject)=>{
        const onAbort=()=>reject(new DOMException('Cancelled','AbortError'));
        if(controller.signal.aborted){onAbort();return;}
        controller.signal.addEventListener('abort',onAbort,{once:true});
        studioCompilerRelay({schoolId:school.schoolId,payload}).then(
          response=>resolve(response.data),
          error=>reject(Error(String(error?.message||'Fallback compiler unavailable. Retry Run shortly.')))
        ).finally(()=>controller.signal.removeEventListener('abort',onAbort));
      });
      if(!Number.isInteger(result?.status?.id)||result.status.id<=2)throw Error('The fallback compiler did not return a completed run. Retry shortly.');
    }else{
      stage=desktopMode?'Sending desktop build to compiler':'Sending to compiler';update();
      cloudAttempted=true;
      result=await request('https://ce.judge0.com/submissions?base64_encoded=false&wait=false',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if(!result.token){cloudFailure=javaCloudFailure({transport:true,continuation,hasInput:Boolean(runInput)});throw Error('The compiler did not return a run token. Retry shortly.');}
      cloudAccepted=true;
      const token=result.token;
      while(!result.status||result.status.id<=2){
        stage=result.status?.id===2?(desktopMode?'Compiling desktop application':'Compiling and running'):'Waiting in compiler queue';update();
        await new Promise((resolve,reject)=>{const onAbort=()=>{clearTimeout(timer);reject(new DOMException('Cancelled','AbortError'));};const timer=setTimeout(()=>{controller.signal.removeEventListener('abort',onAbort);resolve();},900);if(controller.signal.aborted)onAbort();else controller.signal.addEventListener('abort',onAbort,{once:true});});
        result=await request('https://ce.judge0.com/submissions/'+encodeURIComponent(token)+'?base64_encoded=false&fields=stdout,stderr,compile_output,message,status,time,memory,exit_code');
      }
    }
    if(sequence!==executionSequence||(!guestMode&&auth.currentUser?.uid!==runOwner))return;
    if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
    if(autoJava&&cloudAttempted){if([13,14].includes(Number(result.status?.id)))javaCloudCircuit.markUnavailable();else javaCloudCircuit.markAvailable();}
    const error=result.compile_output||result.stderr;
    if(desktopMode){
      if(error||result.status.id>3){
        consoleOut.textContent=(error||String(result.message||result.status.description||'Desktop build failed.'))+'\n\n'+(result.status.description||'Build failed');
        if(error&&currentLang===runLanguage)applyVisualDiagnostics(error,entry);
        updateStudioTerminalStatus('error');
        projectStudio?.recordRun({
          mode:"desktop",engine:"judge0",entry,status:result.status?.description||"Build failed",
          statusId:Number(result.status?.id||0),compileSucceeded:Number(result.status?.id)!==6,
          runSucceeded:false,exitCode:result.exit_code??null,time:result.time||null,memory:result.memory||null,
          stdout:"",stderr:result.stderr||"",compileOutput:result.compile_output||"",
          message:result.message||result.status?.description||"Desktop build failed"
        });
        return;
      }
      const jarBase64=String(result.stdout||'').replace(/\s+/g,'');
      if(!jarBase64.startsWith('UEsDB'))throw Error('The compiler did not return a valid Java desktop package. Retry the run or use Console mode.');
      updateStudioTerminalStatus('finished','Built');
      consoleOut.textContent='Desktop build succeeded. The Swing/AWT application is launching in the Desktop app tab.\nIf your program only prints text and does not open a window, use Console mode instead.';
      document.getElementById('desktopTab')?.click();
      stage='Launching desktop runtime';update();
      launchJavaDesktop(jarBase64);
      projectStudio?.recordRun({
        mode:"desktop",engine:"judge0",entry,status:"launched",statusId:Number(result.status?.id||0),
        compileSucceeded:true,runSucceeded:null,exitCode:result.exit_code??null,
        time:result.time||null,memory:result.memory||null,
        stdout:"",stderr:result.stderr||"",compileOutput:result.compile_output||"",
        message:"Desktop build succeeded; application launch requested."
      });
      notePracticeExecution();
      return;
    }
    const waitingForInput=Boolean(error)&&consoleInputExhausted(error);
    if(waitingForInput){
      batchWaitingStdout=String(result.stdout||'');
      const inputLines=terminalHistoryLines(document.getElementById('stdinInput')?.value||'');
      const supplied=inputLines.length;
      consoleOut.textContent=echoBatchInputs(batchWaitingStdout,inputLines,batchInputAnchors)+
        (supplied?'\n\n[Input history: '+supplied+' line'+(supplied===1?'':'s')+']':'');
      updateStudioTerminalPrompt(result.stdout||'');
      updateStudioTerminalStatus('waiting');
      consoleOut.scrollTop=consoleOut.scrollHeight;
      projectStudio?.recordRun({
        mode:"console",engine:"judge0",entry,status:"waiting for input",
        statusId:Number(result.status?.id||0),compileSucceeded:Number(result.status?.id)!==6,
        runSucceeded:null,exitCode:result.exit_code??null,time:result.time||null,memory:result.memory||null,
        stdout:result.stdout||"",stderr:result.stderr||"",compileOutput:result.compile_output||"",
        stdin:document.getElementById('stdinInput')?.value||"",
        message:"Program requested additional input before completion."
      });
      requestAnimationFrame(()=>document.getElementById('stdinLineInput')?.focus());
      notePracticeExecution();
      return;
    }
    batchWaitingStdout='';
    const inputLines=terminalHistoryLines(document.getElementById('stdinInput')?.value||'');
    const displayedStdout=echoBatchInputs(result.stdout||'',inputLines,batchInputAnchors);
    consoleOut.textContent=(error?error+'\n':'')+
      (displayedStdout||(!error?'Program exited with no output.':''))+
      '\n\n'+(result.status.description||'Finished')+(result.time?' · execution '+result.time+'s':'');
    consoleOut.scrollTop=consoleOut.scrollHeight;
    updateStudioTerminalPrompt('');
    updateStudioTerminalStatus(error||result.status.id>3?'error':'finished');
    if(error&&currentLang===runLanguage)applyVisualDiagnostics(error,entry);
    if(error&&currentLang==='java'&&/HeadlessException|No X11 DISPLAY|headless/i.test(error))consoleOut.textContent+='\n\nThis program appears to open a desktop window. Change Run as to “Desktop GUI (Swing) · Beta” and run it again.';
    if(result.status.id>3&&!error)consoleOut.textContent+='\n'+String(result.message||'Review the execution status above.');
    if(autoJava&&[13,14].includes(Number(result.status?.id)))consoleOut.textContent+='\nJudge0 is unavailable. Click Run to start a new Browser Java session.';
    projectStudio?.recordRun({
      mode:"console",engine:"judge0",entry,status:result.status?.description||"finished",
      statusId:Number(result.status?.id||0),compileSucceeded:Number(result.status?.id)!==6,
      runSucceeded:Number(result.status?.id)===3,exitCode:result.exit_code??null,
      time:result.time||null,memory:result.memory||null,
      stdout:displayedStdout||result.stdout||"",stderr:result.stderr||"",
      compileOutput:result.compile_output||"",stdin:document.getElementById('stdinInput')?.value||"",
      message:result.message||result.status?.description||""
    });
    notePracticeExecution();
  }catch(error){
    if(sequence!==executionSequence||(!guestMode&&auth.currentUser?.uid!==runOwner))return;
    if(autoJava&&cloudAttempted){
      if(stage==='Compiler timed out')cloudFailure=javaCloudFailure({timeout:true,accepted:cloudAccepted,continuation,hasInput:Boolean(runInput)});
      if(cloudFailure?.unavailable)javaCloudCircuit.markUnavailable();
      switchToBrowser=Boolean(cloudFailure?.retryLocally&&!controller.signal.aborted);
    }
    projectStudio?.recordRun({
      mode:desktopMode?"desktop":"console",engine:"judge0",entry,
      status:controller.signal.aborted?"cancelled":"error",
      compileSucceeded:null,runSucceeded:false,
      stderr:controller.signal.aborted?"":String(error?.message||error),
      message:controller.signal.aborted?(stage==='Compiler timed out'?"Compiler timed out":"Run cancelled"):String(error?.message||error)
    });
    updateStudioTerminalStatus(controller.signal.aborted?'cancelled':'error');
    consoleOut.textContent=controller.signal.aborted?(stage==='Compiler timed out'?(autoJava&&cloudFailure?.unavailable?'Judge0 did not finish within 45 seconds. Click Run to start a new Browser Java session; the earlier cloud job may still finish.':'The compiler did not finish within 45 seconds. Your code is saved. Retry, or export the project to run locally.'):'Run cancelled. Your code is unchanged. The remote service may finish the already submitted job.'):'Execution unavailable: '+error.message+'\nYour code is saved on this device when browser storage is available.'+(runLanguage==='java'&&!desktopMode&&!guestMode?'\n'+(currentBrowserJavaAccess().enabled?(autoJava&&cloudFailure?.unavailable?'Click Run to start a new Browser Java session. An uncertain cloud job will not be replayed.':'Select Browser Java to run locally without Judge0.'):'Browser Java unavailable: '+currentBrowserJavaAccess().reason+' Your project is unchanged.'):'');
  }finally{
    clearTimeout(timeout);clearInterval(clock);executionController=null;runBtn.disabled=false;if(sendInputBtn)sendInputBtn.disabled=false;overlay?.classList.add('hidden');end();
    if(switchToBrowser&&sequence===executionSequence&&auth.currentUser?.uid===runOwner&&runProject===(projectStudio?.getActiveProject?.()?.id||null)&&runAssessment===activeAssessmentId()&&javaEngine==='auto'&&currentLang==='java'&&!isJavaDesktopMode()&&!examSessionClosing&&!examMonitorPaused&&!examPolicyPending&&currentBrowserJavaAccess().enabled&&!studioRuntimeIntegration?.locked?.()&&!document.getElementById('studioShell')?.classList.contains('hidden')&&JSON.stringify(sourceSnapshot.files)===JSON.stringify(currentState().files)&&sourceSnapshot.entry===compilerEntry()){
      beginLiveBrowserJava({fallback:true,snapshot:sourceSnapshot});
    }
  }
}

function applyVisualDiagnostics(errorText, defaultFile) {
  const markers = [];
  const lines = errorText.split("\n");
  const lineRegex = new RegExp(`${defaultFile.replace(".", "\\.")}:(\\d+):`);

  lines.forEach((line) => {
    const match = line.match(lineRegex);
    if (match) {
      const lineNum = parseInt(match[1], 10);
      markers.push({
        startLineNumber: lineNum,
        startColumn: 1,
        endLineNumber: lineNum,
        endColumn: 100,
        message: line.trim(),
        severity: monaco.MarkerSeverity.Error,
      });
    }
  });

  if (markers.length > 0 && workspaceFiles[defaultFile]) {
    monaco.editor.setModelMarkers(
      workspaceFiles[defaultFile].model,
      "judge0",
      markers,
    );
  }
}

function executeWebPreview() {
  const files=currentState().files,entry=activeFilename.endsWith('.html')?activeFilename:'index.html';
  let html=bundleWebProject(files,entry);
  const hook='<script>for(const method of ["log","warn","error"]){const original=console[method];console[method]=(...args)=>{original.apply(console,args);parent.postMessage({type:"console",method,data:args.map(x=>typeof x==="object"?JSON.stringify(x):String(x)).join(" ")},"*");};}window.onerror=(message)=>console.error(message);<\/script>';
  html=html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i,match=>match+hook);
  const iframe=document.getElementById('webPreviewFrame');if(iframe)iframe.srcdoc=html;
}

function setupWebConsoleHook() {
  window.addEventListener("message", function (e) {
    if (e.source===document.getElementById("webPreviewFrame")?.contentWindow && e.data && e.data.type === "console") {
      const consoleOut = document.getElementById("consoleOutput");
      if (!consoleOut) return;
      let colorClass = "text-slate-300";
      if (e.data.method === "warn") colorClass = "text-amber-400";
      if (e.data.method === "error") colorClass = "text-rose-400";
      consoleOut.innerHTML += `<div class="${colorClass}">> ${escapeHTML(e.data.data)}</div>`;
      consoleOut.scrollTop = consoleOut.scrollHeight;
    }
  });
}

// ==========================================
// 6. BYOK SOCRATIC AI TUTOR
// ==========================================
async function askMinerva() {
  if(examRestrictionsActive())return alert('AI assistance is unavailable during this examination.');
  await auth.authStateReady();
  if(examRestrictionsActive())return;
  const ownerUid=auth.currentUser?.uid;
  let apiKey = ownerUid?localStorage.getItem("Adminerva_Gemini_Key_"+ownerUid):null;
  if (!apiKey) {
    if (
      confirm(
        "No Gemini API Key found!\n\nTo use Minerva AI Tutor, please add your free Gemini key in Account Settings.\n\nWould you like to go to Settings now?",
      )
    ) {
      window.location.href = "student-settings.html";
    }
    return;
  }

  const btn = document.getElementById("aiTutorBtn");
  const consoleOut = document.getElementById("consoleOutput");

  document.getElementById("consoleTab")?.click();
  if (btn){btn.disabled=true;btn.textContent = "Thinking...";}
  const end=window.beginLoading?.("Minerva is preparing coding guidance…")||(()=>{});

  let context = `I am a student learning to program in ${currentLang}.\nHere are my files:\n`;
  for (const [name, file] of Object.entries(workspaceFiles)) {
    context += `\n--- ${name} ---\n${file.model.getValue()}\n`;
  }
  const errorText = consoleOut ? consoleOut.textContent : "";
  if (errorText.includes("error") || errorText.includes("Exception")) {
    context += `\n\nI just got this error output:\n${errorText}`;
  }

  context += `\n\nPlease act as a Socratic tutor. Do NOT give me the direct code answer. Instead, point out where the issue likely is, explain the concept I might be misunderstanding, and guide me to the solution with a hint. Keep it brief and formatting clean.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: context }] }] }),
      },
    );

    if (!res.ok) throw new Error("API Key invalid or rate limit reached.");
    const data = await res.json();
    const reply = data.candidates[0].content.parts[0].text;

    if (consoleOut) {
      consoleOut.innerHTML += `\n\n<span class="text-purple-400 font-bold">--- ✨ Minerva Tutor ---</span>\n<span class="text-purple-300">${escapeHTML(reply)}</span>\n\n`;
      consoleOut.scrollTop = consoleOut.scrollHeight;
    }
  } catch (error) {
    alert("Minerva Error: " + error.message);
  } finally {
    if (btn){btn.disabled=false;btn.innerHTML = `✨ Ask Minerva`;}
    end();
  }
}

// ==========================================
// 7. UI BINDINGS & RESIZER LOGIC
// ==========================================
function enablePracticeSandbox(){
  const label=document.getElementById("practiceSandboxBanner");
  const link=document.getElementById("practiceReturnLink");
  if(label)label.classList.remove("hidden");
  if(link)link.href=practiceTransfer.returnPage==="guest-practice.html"?practiceReturnUrl(practiceTransfer).replace("student-practice.html","guest-practice.html"):practiceReturnUrl(practiceTransfer);
  // This workspace is temporary. Never allow saving it over personal projects
  // or uploading it to the student's regular cloud version history.
  for(const id of ["languageSelect","cloudSaveProjectBtn","cloudLoadProjectBtn",
    "loadProjectBtn","snapshotBtn","legacyImportBtn","undoRestoreBtn","importZipBtn","importCodeProjectBtn"]){
    const control=document.getElementById(id);
    if(control){control.disabled=true;control.classList.add("hidden")}
  }
}
function notePracticeExecution(){
  if(!practiceMode || !practiceTransfer)return;
  try{
    persistWorkspace();
    const output=document.getElementById("consoleOutput")?.textContent||"";
    if(recordPracticeRun(sessionStorage,ownerUid(),output)){
      practiceTransfer=readPracticeTransfer(sessionStorage,ownerUid());
      const status=document.getElementById("practiceRunStatus");
      if(status)status.textContent="Run attempted ("+practiceTransfer.runCount+"). Return to Practice Lab and describe what you observed.";
    }
  }catch(error){console.warn("Could not record practice run:",error)}
}
/**
 * Two-finger gestures for Monaco on phones/tablets.
 * A single finger is left entirely to Monaco for caret placement, selections,
 * and its built-in scrolling. Two fingers control viewport pan and font zoom.
 */
function initializeStudioEditorTouchGestures(){
  const surface=document.getElementById('editorContainer');
  if(!surface||!editorInstance)return;
  const supportsTouch=()=>window.matchMedia('(pointer:coarse)').matches||navigator.maxTouchPoints>0;
  const clampFont=value=>Math.max(STUDIO_EDITOR_FONT_MIN,Math.min(STUDIO_EDITOR_FONT_MAX,value));
  const fingers=event=>Array.from(event.touches).filter(t=>surface.contains(t.target));
  const centerOf=points=>({
    x:(points[0].clientX+points[1].clientX)/2,
    y:(points[0].clientY+points[1].clientY)/2
  });
  const distanceOf=points=>Math.hypot(
    points[0].clientX-points[1].clientX,
    points[0].clientY-points[1].clientY
  );
  let gesture=null;
  const begin=event=>{
    if(!supportsTouch())return;
    const points=fingers(event);
    if(points.length!==2||event.touches.length!==2||!editorInstance.getModel())return;
    const distance=distanceOf(points);
    if(distance<12)return;
    gesture={
      center:centerOf(points),
      distance,
      font:editorInstance.getOption(monaco.editor.EditorOption.fontSize)
    };
  };
  surface.addEventListener('touchstart',event=>{
    if(event.touches.length===2){
      begin(event);
      if(gesture){event.preventDefault();event.stopPropagation();}
    }else if(event.touches.length!==2)gesture=null;
  },{capture:true,passive:false});
  surface.addEventListener('touchmove',event=>{
    if(!gesture)return;
    const points=fingers(event);
    if(points.length!==2||event.touches.length!==2){
      gesture=null;
      return;
    }
    // Prevent browser page zoom/scroll only during a two-finger editor gesture.
    event.preventDefault();
    event.stopPropagation();
    const currentCenter=centerOf(points);
    const currentDistance=Math.max(12,distanceOf(points));
    const previous=gesture;
    const dx=currentCenter.x-previous.center.x;
    const dy=currentCenter.y-previous.center.y;
    const oldFont=editorInstance.getOption(monaco.editor.EditorOption.fontSize);
    const desiredFont=clampFont(previous.font*(currentDistance/previous.distance));
    const nextFont=Math.round(desiredFont);
    const previousLeft=editorInstance.getScrollLeft();
    const previousTop=editorInstance.getScrollTop();
    if(nextFont!==oldFont)setStudioEditorFontSize(nextFont);
    const appliedScale=nextFont/oldFont;
    const bounds=surface.getBoundingClientRect();
    const anchorX=currentCenter.x-bounds.left;
    const anchorY=currentCenter.y-bounds.top;
    // Fingers moving left show columns farther right; moving up shows later lines.
    // Keep the touched content approximately under the pinch midpoint.
    editorInstance.setScrollLeft(Math.max(0,(previousLeft+anchorX)*appliedScale-anchorX-dx));
    editorInstance.setScrollTop(Math.max(0,(previousTop+anchorY)*appliedScale-anchorY-dy));
    gesture={center:currentCenter,distance:currentDistance,font:desiredFont};
  },{capture:true,passive:false});
  const end=event=>{
    if(event.touches.length!==2)gesture=null;
    else if(gesture)begin(event);
  };
  surface.addEventListener('touchend',end,{capture:true,passive:true});
  surface.addEventListener('touchcancel',()=>{gesture=null;},{capture:true,passive:true});
  window.addEventListener('blur',()=>{gesture=null;});
}

function initializeMobileStudio(){
  const panel=document.getElementById('studioPanelCode');
  const explorer=document.getElementById('projectExplorer');
  const actions=document.getElementById('studioMobileActions');
  const backdrop=document.getElementById('studioMobileBackdrop');
  const filesButton=document.getElementById('studioMobileFiles');
  const moreButton=document.getElementById('studioMobileMore');
  const editorButton=document.getElementById('studioMobileEditor');
  const terminalButton=document.getElementById('studioMobileTerminal');
  const primaryActions=document.getElementById('studioPrimaryActions');
  const primaryRun=document.getElementById('runBtn');
  const primaryStop=document.getElementById('studioPrimaryStop');
  let syncAssessmentRibbon=()=>{};
  const toolbar=document.querySelector('.studio-mobile-toolbar');
  const projectBar=document.querySelector('.studio-project-bar');
  const toolsBar=document.querySelector('.studio-tabs');
  const toolsPanel=document.getElementById('studioToolsPanel');
  const toolsToggle=document.getElementById('studioMobileToolsToggle');
  const taskButton=document.getElementById('studioMobileTask');
  const taskDock=document.getElementById('studioAssignmentDock');
  const taskClose=document.getElementById('studioTaskClose');
  const taskAssigned=document.getElementById('assignedProjectBanner');
  const taskPersonalized=document.getElementById('studioPersonalizedTask');
  const taskOverview=document.getElementById('studioTaskOverview');
  const taskBar=document.getElementById('studioTaskBar');
  const taskBarTitle=document.getElementById('studioTaskBarTitle');
  const taskBarType=document.getElementById('studioTaskBarType');
  const taskBarStatus=document.getElementById('studioTaskBarStatus');
  const taskDockStatus=document.getElementById('studioTaskDockStatus');
  const taskDesktopOpen=document.getElementById('studioTaskOpenDesktop');
  const taskJumpButtons=taskDock?.querySelectorAll('[data-task-jump]')||[];
  const taskAssessmentId=new URLSearchParams(location.search).get('assessment');
  if(!panel||!explorer||!actions||!backdrop||!toolbar)return;
  const compact=()=>window.matchMedia('(max-width:767px)').matches;
  const commandBar=document.querySelector('.studio-command-bar');
  const setupRibbon=()=>{
    if(!commandBar||document.getElementById('studioRibbon'))return;
    const ribbon=document.createElement('div');
    ribbon.id='studioRibbon';
    ribbon.className='studio-ribbon';
    ribbon.setAttribute('aria-label','Studio command ribbon');

    const tabs=document.createElement('div');
    tabs.className='studio-ribbon-tabs';
    tabs.setAttribute('role','tablist');
    tabs.setAttribute('aria-label','Studio command categories');

    const panels=document.createElement('div');
    panels.className='studio-ribbon-panels';

    const defs=[
      {id:'home',label:'Home',nodes:[
        document.getElementById('formatBtn')
      ]},
      {id:'project',label:'Project',nodes:[
        document.getElementById('languageSelect'),
        document.getElementById('studioProjectMenu'),
        document.getElementById('projectZipInput'),
        document.getElementById('projectSettingsBtn')
      ]},
      {id:'run',label:'Run',nodes:[
        document.getElementById('javaRunModeLabel'),
        document.getElementById('javaRunMode'),
        document.getElementById('javaEngineLabel'),
        document.getElementById('javaEngineSelect')
      ]},
      {id:'assessment',label:'Assessment',nodes:[
        document.getElementById('studioSubmitAssessment')
      ]},
      {id:'tools',label:'Tools',nodes:[
        document.getElementById('studioXmlLabLink'),
        document.getElementById('studioEvidenceMenuBtn'),
        document.getElementById('studioRunHistoryMenuBtn'),
        document.getElementById('aiTutorBtn'),
        document.getElementById('studioPreferencesBtn')
      ]}
    ].filter(def=>def.nodes.some(Boolean));

    const focusRibbon=()=>window.matchMedia('(min-width:768px) and (max-height:900px)').matches;
    const selectTab=(id,{toggle=false,open=true}={})=>{
      const requested=[...tabs.querySelectorAll('[data-studio-ribbon-tab]')].find(button=>button.dataset.studioRibbonTab===id);
      const chosen=defs.some(item=>item.id===id)&&requested&&!requested.hidden?id:'home';
      const wasSelected=tabs.querySelector('[data-studio-ribbon-tab][aria-selected="true"]')?.dataset.studioRibbonTab===chosen;
      for(const button of tabs.querySelectorAll('[data-studio-ribbon-tab]')){
        const active=button.dataset.studioRibbonTab===chosen;
        button.setAttribute('aria-selected',String(active));
        button.tabIndex=active?0:-1;
        button.setAttribute('aria-expanded',String(
          active&&(!focusRibbon()||ribbon.dataset.panelOpen==="true")
        ));
      }
      for(const panel of panels.querySelectorAll('[data-studio-ribbon-panel]')){
        panel.hidden=panel.dataset.studioRibbonPanel!==chosen;
      }
      if(focusRibbon()){
        const nextOpen=toggle&&wasSelected
          ?ribbon.dataset.panelOpen!=="true"
          :Boolean(open);
        ribbon.dataset.panelOpen=String(nextOpen);
        for(const button of tabs.querySelectorAll('[data-studio-ribbon-tab]')){
          button.setAttribute('aria-expanded',String(
            button.dataset.studioRibbonTab===chosen&&nextOpen
          ));
        }
      }else{
        ribbon.dataset.panelOpen="true";
      }
      try{sessionStorage.setItem('Adminerva_Studio_Ribbon_Tab_v1',chosen);}catch{}
      requestAnimationFrame(()=>editorInstance?.layout());
    };
    const closeFocusRibbon=()=>{
      if(!focusRibbon())return;
      ribbon.dataset.panelOpen="false";
      for(const button of tabs.querySelectorAll('[data-studio-ribbon-tab]'))
        button.setAttribute('aria-expanded','false');
    };

    for(const def of defs){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.studioRibbonTab=def.id;
      button.setAttribute('role','tab');
      button.setAttribute('aria-controls','studioRibbonPanel-'+def.id);
      button.textContent=def.label;
      button.addEventListener('click',()=>selectTab(def.id,{toggle:true,open:true}));
      tabs.appendChild(button);

      const panel=document.createElement('div');
      panel.id='studioRibbonPanel-'+def.id;
      panel.className='studio-ribbon-panel';
      panel.dataset.studioRibbonPanel=def.id;
      panel.setAttribute('role','tabpanel');
      panel.setAttribute('aria-label',def.label+' commands');
      for(const node of def.nodes)if(node)panel.appendChild(node);
      panels.appendChild(panel);
    }

    // Task has one permanent entry beside Projects. The ribbon's Assessment
    // tab remains reserved for submission controls.

    const examIndicator=document.createElement('div');
    examIndicator.id='studioExamIndicator';
    examIndicator.className='studio-exam-indicator hidden';
    const examIndicatorButton=document.createElement('button');
    examIndicatorButton.id='studioExamIndicatorButton';
    examIndicatorButton.type='button';
    examIndicatorButton.className='studio-exam-indicator-button';
    examIndicatorButton.setAttribute('aria-expanded','false');
    examIndicatorButton.setAttribute('aria-controls','studioExamIndicatorTooltip');
    examIndicatorButton.innerHTML='<span class="studio-exam-dot" aria-hidden="true"></span><span id="studioExamIndicatorLabel">Exam restrictions</span>';
    const examTooltip=document.createElement('div');
    examTooltip.id='studioExamIndicatorTooltip';
    examTooltip.className='studio-exam-tooltip';
    // This disclosure includes interactive readiness controls, not just a tooltip.
    examTooltip.setAttribute('role','region');
    examTooltip.setAttribute('aria-label','Exam restrictions and Companion readiness');
    examTooltip.innerHTML='<strong id="studioExamIndicatorTitle">Exam restrictions active</strong><p id="studioExamIndicatorText">Code copying/pasting, imports, previous versions and the AI helper are disabled for this practical exam.</p><a href="student-assessments.html">Open My Assessments</a>';
    const approvedNotice=document.createElement('p');
    approvedNotice.id='studioApprovedExamNotice';approvedNotice.hidden=true;
    approvedNotice.setAttribute('role','status');
    approvedNotice.style.cssText='max-height:min(12rem,35dvh);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere';
    const companionStatus=document.createElement("p");
    companionStatus.id="studioCompanionStatus";companionStatus.hidden=true;companionStatus.setAttribute("role","status");
    const connectCompanion=document.createElement("button");connectCompanion.type="button";connectCompanion.hidden=true;
    connectCompanion.style.cssText="width:100%;white-space:normal;min-height:44px;padding:.35rem .65rem;border:1px solid currentColor;border-radius:.5rem";
    connectCompanion.addEventListener("click",event=>{event.stopPropagation();void studentExamNoticeView?.toggleConnection();});
    const integrityStatus=document.createElement("p");
    integrityStatus.id="studioIntegrityStatus";integrityStatus.hidden=true;integrityStatus.setAttribute("role","status");
    examTooltip.append(approvedNotice,integrityStatus,companionStatus,connectCompanion);
    const noticeApi=httpsCallable(getFunctions(app,'asia-southeast1'),'schoolAssessments',{timeout:10000});
    studentExamNoticeView=createExamNoticeView({
      scope:()=>{
        const project=projectStudio?.getActiveProject?.(),binding=project?.assessment,context=verifiedLaunchContext;
        const uid=auth.currentUser?.uid,epoch=Number(binding?.sessionEpoch||0);
        if(guestMode||examPolicyPending||examSessionClosing||examMonitorPaused||!uid||!context?.canonicalV4||
           !context.schoolId||!binding?.offeringId||context.offeringId!==binding.offeringId||context.assessmentId!==binding.taskId||
           verifiedBrowserExamSession?.taskId!==binding.taskId||verifiedBrowserExamSession?.epoch!==epoch||
           Date.now()-verifiedBrowserExamSession.at>10000||navigator.onLine===false)return null;
        return {schoolId:context.schoolId,offeringId:binding.offeringId,taskId:binding.taskId,sessionEpoch:epoch,uid,projectId:project.id};
      },
      read:async scope=>{
        const school=await currentV4StudioSchool();
        if(school?.schoolId!==scope.schoolId||auth.currentUser?.uid!==scope.uid)throw Error('School context changed.');
        const result=(await noticeApi({schoolId:scope.schoolId,offeringId:scope.offeringId,taskId:scope.taskId,action:'exam_integrity_status',examRole:'student'})).data;
        const current=await currentV4StudioSchool();
        if(current?.schoolId!==scope.schoolId||auth.currentUser?.uid!==scope.uid)throw Error('School context changed.');
        return result;
      },
      render:text=>{approvedNotice.textContent=text;approvedNotice.hidden=!text;},
      client:()=>window.adminervaClient,
      readHost:()=>window.adminervaClient?.getCompanionStatus?.(),
      renderCompanion:text=>{companionStatus.textContent=text;companionStatus.hidden=!text;},
      renderIntegrity:text=>{integrityStatus.textContent=text;integrityStatus.hidden=!text;},
      connectionAction:async(scope,action,details)=>{
        const school=await currentV4StudioSchool();
        if(school?.schoolId!==scope.schoolId||auth.currentUser?.uid!==scope.uid)throw Error("School context changed.");
        return (await noticeApi({schoolId:scope.schoolId,offeringId:scope.offeringId,taskId:scope.taskId,examRole:"student",expectedSessionEpoch:scope.sessionEpoch,action,...details})).data;
      },
      renderConnection:state=>{connectCompanion.hidden=!state;connectCompanion.disabled=!state||state.busy;connectCompanion.textContent=state?.busy?"Checking connection…":state?.connected?"Disconnect":state?.recovering?"Check previous connection":"Connect readiness only (no monitoring)";}
    });
    document.addEventListener('adminerva:school-ready',()=>studentExamNoticeView?.clear());
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')studentExamNoticeView?.clear();});
    window.addEventListener('pagehide',()=>studentExamNoticeView?.clear());
    examIndicator.append(examIndicatorButton,examTooltip);
    // Keep the compact exam state with the task entry, not inside a hidden ribbon panel.
    primaryActions?.appendChild(examIndicator);
    examIndicatorButton.addEventListener('click',event=>{
      event.stopPropagation();
      const open=!examIndicator.classList.contains('is-open');
      examIndicator.classList.toggle('is-open',open);
      examIndicatorButton.setAttribute('aria-expanded',String(open));
      if(open)void studentExamNoticeView?.open();else studentExamNoticeView?.dismiss();
    });
    document.addEventListener('click',event=>{
      if(examIndicator.contains(event.target))return;
      examIndicator.classList.remove('is-open');
      examIndicatorButton.setAttribute('aria-expanded','false');
      studentExamNoticeView?.dismiss();
    });
    document.addEventListener('pointerdown',event=>{
      if(!focusRibbon()||ribbon.contains(event.target))return;
      closeFocusRibbon();
    });

    const more=document.getElementById('studioMoreMenu');
    more?.remove();

    tabs.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const buttons=[...tabs.querySelectorAll('[data-studio-ribbon-tab]:not([hidden])')];
      const current=Math.max(0,buttons.indexOf(document.activeElement));
      let next=current;
      if(event.key==='ArrowRight')next=(current+1)%buttons.length;
      if(event.key==='ArrowLeft')next=(current-1+buttons.length)%buttons.length;
      if(event.key==='Home')next=0;
      if(event.key==='End')next=buttons.length-1;
      event.preventDefault();
      buttons[next].focus();
      selectTab(buttons[next].dataset.studioRibbonTab,{open:true});
    });

    commandBar.replaceWith(ribbon);
    ribbon.append(tabs,panels);
    let initial='home';
    try{
      const saved=sessionStorage.getItem('Adminerva_Studio_Ribbon_Tab_v1');
      if(saved)initial=saved;
    }catch{}
    selectTab(initial,{open:!focusRibbon()});
    syncAssessmentRibbon=({linked=false,eligible=false,personal=false}={})=>{
      const submit=document.getElementById('studioSubmitAssessment');
      const tab=tabs.querySelector('[data-studio-ribbon-tab="assessment"]');
      const target=linked?primaryActions:panels.querySelector('[data-studio-ribbon-panel="assessment"]');
      if(submit&&target&&submit.parentElement!==target)target.appendChild(submit);
      if(submit)submit.toggleAttribute('data-context-unavailable',linked?!eligible:!personal);
      if(tab){tab.hidden=!personal;
        if(tab.hidden&&tab.getAttribute('aria-selected')==='true')selectTab('home',{open:false});
      }
    };
    const runTab=tabs.querySelector('[data-studio-ribbon-tab="run"]');
    const refreshRunTab=()=>{
      if(!runTab)return;
      runTab.hidden=['javaRunMode','javaEngineSelect'].every(id=>document.getElementById(id)?.classList.contains('hidden'));
      if(runTab.hidden&&runTab.getAttribute('aria-selected')==='true')selectTab('home',{open:false});
    };
    for(const id of ['javaRunMode','javaEngineSelect']){
      const node=document.getElementById(id);
      if(node)new MutationObserver(refreshRunTab).observe(node,{attributes:true,attributeFilter:['class']});
    }
    refreshRunTab();
    const ribbonMedia=window.matchMedia('(min-width:768px) and (max-height:900px)');
    ribbonMedia.addEventListener?.('change',()=>{
      selectTab(
        tabs.querySelector('[data-studio-ribbon-tab][aria-selected="true"]')?.dataset.studioRibbonTab||'home',
        {open:!ribbonMedia.matches}
      );
    });
    refreshExamControls();
  };
  setupRibbon();
  const setToolsOpen=open=>{
    toolsPanel?.classList.toggle('studio-tools-open',Boolean(open));
    toolsBar?.classList.toggle('studio-tabs-expanded',Boolean(open));
    toolsToggle?.setAttribute('aria-expanded',String(Boolean(open)));
  };
  toolsToggle?.addEventListener('click',()=>{
    const opening=!toolsPanel?.classList.contains('studio-tools-open');
    if(opening)closeDrawer();
    setToolsOpen(opening);
  });
  toolsPanel?.addEventListener('click',event=>{
    if(event.target.closest('[data-studio-view]')&&compact())setToolsOpen(false);
  });
  let activeDrawer=null;
  let submittedLocally=null;
  let briefProjectId=null;
  const taskAvailable=()=>{
    const project=projectStudio?.getActiveProject?.();
    if(!project||guestMode||practiceMode)return false;
    const linked=String(project.assessment?.assessmentId||'');
    return Boolean((linked&&linked===taskAssessmentId)||(briefProjectId===project.id&&taskAssigned&&!taskAssigned.classList.contains('hidden')));
  };
  const refreshTaskButton=()=>{
    const available=Boolean(taskAvailable());
    const submit=document.getElementById('studioSubmitAssessment');
    const project=projectStudio?.getActiveProject?.();
    const linked=Boolean(project?.assessment?.assessmentId);
    const context=linked&&activeAssessmentId()===taskAssessmentId?window.adminervaStudioAssessmentContext:null;
    // The submission dialog reads current authoritative submission/grade status.
    // A stale readOnly flag must not prevent opening it for a verified ordinary school task.
    const ordinarySchool=verifiedLaunchContext?.canonicalV4===true&&verifiedLaunchContext.assessmentId===activeAssessmentId()&&
      verifiedLaunchContext.manualOpenRequired!==true&&verifiedLaunchContext.practicalExam!==true&&
      !Number(verifiedLaunchContext.manualSessionEpoch||0)&&!Number(project?.assessment?.sessionEpoch||0);
    const eligible=Boolean(linked&&available&&!examPolicyPending&&
      (ordinarySchool||(!context?.readOnly&&['ready','not-personalized'].includes(context?.status))));
    if(submit)submit.textContent=linked?'Submit':'Submit to assessment…';
    syncAssessmentRibbon({linked,eligible,personal:Boolean(project&&!linked&&!guestMode&&!practiceMode)});
    taskButton?.classList.toggle('hidden',!available);
    taskBar?.classList.toggle('hidden',!available);
    if(!available&&activeDrawer==='task')closeDrawer();
    if(!available)return;
    const overviewReady=taskOverview&&!taskOverview.classList.contains('hidden');
    const assignedReady=taskAssigned&&!taskAssigned.classList.contains('hidden');
    const individualReady=taskPersonalized&&!taskPersonalized.classList.contains('hidden');
    const kind=overviewReady
      ?(taskOverview.dataset.taskKind||'Studio assignment')
      :(assignedReady?'Assigned project':'Studio assignment');
    const title=overviewReady
      ?document.getElementById('studioTaskOverviewTitle')?.textContent
      :(assignedReady?document.getElementById('assignedProjectTitle')?.textContent:null);
    const status=submittedLocally&&submittedLocally.assessmentId===taskAssessmentId
      ?'Revision '+submittedLocally.revision+' submitted'
      :context?.status==='unavailable'?'Task unavailable'
      :context?.status==='waiting_for_teacher'?'Waiting for teacher'
      :context?.status==='loading'?'Loading assignment'
      :context?.status==='ready'&&context.readOnly===true?'Submitted · reference'
      :context?.status==='ready'?'Individual version ready'
      :context?.status==='not-personalized'?'Instructions ready'
      :overviewReady||assignedReady?'Instructions available':'Loading assignment';
    if(taskBarTitle)taskBarTitle.textContent=title||'Assigned Studio task';
    if(taskBarType)taskBarType.textContent=kind;
    if(taskBarStatus)taskBarStatus.textContent=status;
    if(taskDockStatus)taskDockStatus.textContent=status;
    taskButton?.setAttribute('title',(title||'View task')+' · '+status);
    taskButton?.setAttribute('aria-label','Open task instructions: '+(title||'Assigned Studio task')+'. '+status);
    const taskSubmitShortcut=document.getElementById('studioTaskSubmitShortcut');
    if(taskSubmitShortcut){
      const disabled=!eligible||Boolean(submit?.disabled);
      taskSubmitShortcut.disabled=disabled;
      taskSubmitShortcut.title=context?.readOnly===true&&!ordinarySchool
        ?'This personalized attempt has already been submitted.'
        :disabled?'Assignment must finish loading before submission.'
        :'Submit a frozen project revision';
    }
    for(const button of taskJumpButtons){
      const target=button.dataset.taskJump;
      const visible=target==='instructions'
        ?(overviewReady||assignedReady)
        :target==='personalized'?individualReady
        :target==='criteria'&&overviewReady&&
          !document.getElementById('studioTaskOverviewCriteria')?.classList.contains('hidden');
      button.classList.toggle('hidden',!visible);
    }
  };
  const closeDrawer=()=>{
    explorer.classList.remove('studio-drawer-open');
    actions.classList.remove('studio-drawer-open');
    taskDock?.classList.remove('studio-assignment-open');
    taskDock?.removeAttribute('role');
    taskDock?.removeAttribute('aria-modal');
    taskDock?.setAttribute('aria-hidden','true');
    taskDesktopOpen?.setAttribute('aria-expanded','false');
    backdrop.classList.add('hidden');
    activeDrawer=null;
    filesButton?.setAttribute('aria-expanded','false');
    moreButton?.setAttribute('aria-expanded','false');
    taskButton?.setAttribute('aria-expanded','false');
  };
  const showDrawer=side=>{
    if((!compact()&&side!=='task')||(side==='task'&&!taskAvailable()))return;
    if(activeDrawer===side){closeDrawer();return;}
    closeDrawer();
    setToolsOpen(false);
    activeDrawer=side;
    if(side==='task'){
      taskDock?.classList.add('studio-assignment-open');
      taskDock?.setAttribute('role','dialog');
      taskDock?.setAttribute('aria-modal','true');
      taskDock?.setAttribute('aria-hidden','false');
      taskDesktopOpen?.setAttribute('aria-expanded','true');
      taskPersonalized?.setAttribute('open','');
      taskDock?.scrollTo({top:0});
      taskClose?.focus();
    }else{
      (side==='files'?explorer:actions).classList.add('studio-drawer-open');
    }
    backdrop.classList.remove('hidden');
    ({files:filesButton,actions:moreButton,task:taskButton}[side])?.setAttribute('aria-expanded','true');
  };
  const setPane=pane=>{
    const value=pane==='terminal'?'terminal':'editor';
    const previous=panel.dataset.mobilePane;
    if(compact()&&previous!==value){
      // A hidden Monaco textarea or console input must not retain the mobile
      // keyboard after switching panes.
      const active=document.activeElement;
      const otherPane=document.getElementById(value==='terminal'?'editorPane':'outputPane');
      if(otherPane?.contains(active))active?.blur?.();
    }
    panel.dataset.mobilePane=value;
    editorButton?.setAttribute('aria-pressed',String(value==='editor'));
    terminalButton?.setAttribute('aria-pressed',String(value==='terminal'));
    if(value==='terminal'){
      terminalButton?.removeAttribute('data-unread');
      terminalButton?.setAttribute('aria-label','Show terminal');
    }
    closeDrawer();
    requestAnimationFrame(()=>{
      if(value==='editor')editorInstance?.layout();
      else {
        const output=document.getElementById('consoleOutput');
        if(output)output.scrollTop=output.scrollHeight;
      }
    });
  };
  filesButton?.addEventListener('click',()=>showDrawer('files'));
  moreButton?.addEventListener('click',()=>showDrawer('actions'));
  taskButton?.addEventListener('click',()=>showDrawer('task'));
  taskDesktopOpen?.addEventListener('click',()=>showDrawer('task'));
  const focusTaskTrigger=()=>{taskButton?.focus();};
  taskClose?.addEventListener('click',()=>{
    closeDrawer();
    focusTaskTrigger();
  });
  taskDock?.querySelector('.studio-task-jumps')?.addEventListener('click',event=>{
    const jump=event.target.closest('[data-task-jump]')?.dataset.taskJump;
    if(!jump)return;
    const target=jump==='personalized'
      ?taskPersonalized
      :jump==='criteria'?document.getElementById('studioTaskOverviewCriteria')
      :taskOverview&&!taskOverview.classList.contains('hidden')?taskOverview:taskAssigned;
    if(!target||target.classList.contains('hidden'))return;
    if(jump==='personalized'||jump==='criteria')target.open=true;
    target.scrollIntoView({block:'start',behavior:
      window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  });
  document.getElementById('studioTaskSubmitShortcut')?.addEventListener('click',()=>{
    closeDrawer();
    document.getElementById('studioSubmitAssessment')?.click();
  });
  for(const section of [taskAssigned,taskPersonalized,taskOverview,
    document.getElementById('studioTaskOverviewCriteria')]){
    if(section)new MutationObserver(refreshTaskButton).observe(section,{
      attributes:true,attributeFilter:['class']
    });
  }
  window.addEventListener('adminerva:studio-ready',()=>{
    const project=projectStudio?.getActiveProject?.();
    if(briefProjectId===null&&new URLSearchParams(location.search).has('project')&&project)briefProjectId=project.id;
    submittedLocally=null;refreshTaskButton();syncPrimaryPlacement();
  });
  window.addEventListener('adminerva:studio-home',()=>{if(briefProjectId)briefProjectId='closed';submittedLocally=null;refreshTaskButton();});
  const submitControl=document.getElementById('studioSubmitAssessment');
  if(submitControl)new MutationObserver(refreshTaskButton).observe(submitControl,{attributes:true,attributeFilter:['disabled']});
  window.addEventListener('adminerva:studio-assessment-context',refreshTaskButton);
  window.addEventListener('adminerva:studio-task-overview',refreshTaskButton);
  window.addEventListener('adminerva:studio-variant-ready',refreshTaskButton);
  document.addEventListener('adminerva:studio-submitted',event=>{
    if(event.detail?.assessmentId===activeAssessmentId()){
      submittedLocally={assessmentId:taskAssessmentId,revision:event.detail.revision||event.detail.version};
      refreshTaskButton();
    }
  });
  document.getElementById('studioMobileCloseFiles')?.addEventListener('click',closeDrawer);
  document.getElementById('studioMobileCloseMore')?.addEventListener('click',closeDrawer);
  document.getElementById('studioMobileBackToProjects')?.addEventListener('click',()=>{
    closeDrawer();
    document.getElementById('backToProjectsBtn')?.click();
  });
  editorButton?.addEventListener('click',()=>setPane('editor'));
  terminalButton?.addEventListener('click',()=>setPane('terminal'));
  primaryRun?.addEventListener('click',()=>{
    if(panel.classList.contains('hidden'))projectStudio?.switchStudioView?.('code');
    if(compact()&&studioPreferences.autoTerminal&&!panel.classList.contains('hidden'))setPane('terminal');
  },true);
  // Forward Stop to the existing runtime-specific action, never a second
  // cancellation implementation. Its state follows the canonical controls.
  const stopTarget=()=>{
    if(executionController)return document.getElementById('cancelRunBtn');
    for(const id of ['stopCheerpjBtn','stopDesktopBtn']){
      const node=document.getElementById(id);if(node&&!node.classList.contains('hidden'))return node;
    }
    const banner=document.getElementById('studioQueueBanner');
    return banner&&!banner.classList.contains('hidden')?document.getElementById('studioCancelQueueBtn'):null;
  };
  const refreshStop=()=>{
    if(!primaryStop)return;
    const target=stopTarget();primaryStop.hidden=!target;primaryStop.disabled=Boolean(target?.disabled);
  };
  primaryStop?.addEventListener('click',()=>{const target=stopTarget();if(target&&!target.disabled)target.click();refreshStop();});
  for(const id of ['runBtn','executionOverlay','studioQueueBanner','studioCancelQueueBtn','stopCheerpjBtn','stopDesktopBtn']){
    const node=document.getElementById(id);if(node)new MutationObserver(refreshStop).observe(node,{attributes:true,attributeFilter:['class','disabled']});
  }
  refreshStop();
  for(const id of ['studioEvidenceMenuBtn','studioRunHistoryMenuBtn']){
    document.getElementById(id)?.addEventListener('click',()=>closeDrawer());
  }
  backdrop.addEventListener('click',closeDrawer);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'){
      if(activeDrawer){
        const trigger=activeDrawer==='task'
          ?taskButton
          :({files:filesButton,actions:moreButton}[activeDrawer]);
        closeDrawer();
        trigger?.focus();
      }
      setToolsOpen(false);
    }
    if(event.key==='Tab'&&activeDrawer==='task'){
      const focusable=[...(taskDock?.querySelectorAll(
        'a[href],button:not([disabled]):not(.hidden),summary,[tabindex]:not([tabindex="-1"])'
      )||[])].filter(node=>node.getClientRects().length);
      if(focusable.length){
        const first=focusable[0],last=focusable[focusable.length-1];
        if(event.shiftKey&&document.activeElement===first){
          event.preventDefault();last.focus();
        }else if(!event.shiftKey&&document.activeElement===last){
          event.preventDefault();first.focus();
        }
      }
    }
  });
  explorer.addEventListener('click',event=>{
    if(compact()&&event.target.closest('.pg-file,[role="treeitem"],.pg-tree button')){
      setTimeout(()=>{closeDrawer();setPane('editor');},0);
    }
  });
  const syncPrimaryPlacement=()=>{
    if(!primaryActions)return;
    const desktop=!compact()&&toolsBar&&!toolsBar.classList.contains('hidden');
    const target=desktop?toolsBar:toolbar;
    if(primaryActions.parentElement!==target)target.appendChild(primaryActions);
    toolbar.dataset.primaryFallback=String(!desktop);
  };
  const resize=()=>{
    syncPrimaryPlacement();
    if(!compact()){
      if(activeDrawer!=='task')closeDrawer();
      setToolsOpen(false);
      panel.removeAttribute('data-mobile-pane');
      requestAnimationFrame(()=>editorInstance?.layout());
    }else if(!panel.dataset.mobilePane){
      setPane('editor');
    }
    if(taskDock)taskDock.setAttribute('aria-hidden',String(activeDrawer!=='task'));
    refreshTaskButton();
  };
  const syncCodeToolbar=()=>{
    // Design, Database, Evidence and Monitor keep their own full work areas.
    // Mobile editing controls belong to Code only.
    toolbar.dataset.codeView=String(!panel.classList.contains('hidden'));
    if(panel.classList.contains('hidden'))closeDrawer();
  };
  new MutationObserver(syncCodeToolbar).observe(panel,{attributes:true,attributeFilter:['class']});
  syncCodeToolbar();
  window.addEventListener('resize',resize);
  if(toolsBar)new MutationObserver(syncPrimaryPlacement).observe(toolsBar,{attributes:true,attributeFilter:['class']});

  // Use the visible browser viewport while the on-screen keyboard is open.
  // 100dvh alone is inconsistent across mobile keyboard/URL-bar combinations:
  // it can leave the terminal input or Monaco cursor behind the keyboard.
  const visual=window.visualViewport;
  const studio=document.getElementById('studioShell');
  const root=document.body;
  let keyboardBaseline=Math.round(visual?.height||window.innerHeight);
  let viewportFrame=0;
  const focusedStudioField=()=>{
    const active=document.activeElement;
    return studio?.contains(active)&&Boolean(active?.matches?.(
      'input, textarea, [contenteditable="true"]'
    ));
  };
  const syncVisibleWorkspace=()=>{
    if(viewportFrame)cancelAnimationFrame(viewportFrame);
    viewportFrame=requestAnimationFrame(()=>{
      viewportFrame=0;
      if(!compact()){
        root.classList.remove('studio-mobile-keyboard-open');
        root.style.removeProperty('--studio-mobile-visual-height');
        keyboardBaseline=Math.round(visual?.height||window.innerHeight);
        return;
      }
      const visibleHeight=Math.round(visual?.height||window.innerHeight);
      if(!focusedStudioField()||visibleHeight>=keyboardBaseline-80){
        keyboardBaseline=Math.max(keyboardBaseline,visibleHeight);
      }
      const keyboardOpen=focusedStudioField()&&keyboardBaseline-visibleHeight>=120;
      root.classList.toggle('studio-mobile-keyboard-open',keyboardOpen);
      if(keyboardOpen){
        root.style.setProperty('--studio-mobile-visual-height',Math.max(230,visibleHeight)+'px');
      }else{
        root.style.removeProperty('--studio-mobile-visual-height');
      }
      editorInstance?.layout();
      if(keyboardOpen&&panel.dataset.mobilePane==='terminal'){
        const output=document.getElementById('consoleOutput');
        if(output)output.scrollTop=output.scrollHeight;
      }
    });
  };
  visual?.addEventListener('resize',syncVisibleWorkspace);
  window.addEventListener('resize',syncVisibleWorkspace);
  document.addEventListener('focusin',event=>{
    if(studio?.contains(event.target))syncVisibleWorkspace();
  });
  document.addEventListener('focusout',event=>{
    if(studio?.contains(event.target))requestAnimationFrame(syncVisibleWorkspace);
  });
  window.addEventListener('orientationchange',()=>{
    keyboardBaseline=Math.round(visual?.height||window.innerHeight);
    syncVisibleWorkspace();
  });

  // A new result may arrive while the learner is still editing. Keep the
  // workspace on Editor, but provide an unobtrusive terminal notification.
  const outputObserverTarget=document.getElementById('consoleOutput');
  if(outputObserverTarget&&terminalButton){
    new MutationObserver(()=>{
      if(!compact()||panel.classList.contains('hidden')||
        panel.dataset.mobilePane==='terminal')return;
      const result=outputObserverTarget.textContent||'';
      if(!result||result==='Your output will appear here. Select Run when ready.')return;
      terminalButton.setAttribute('data-unread','true');
      terminalButton.setAttribute('aria-label','Show terminal — new output');
    }).observe(outputObserverTarget,{childList:true,characterData:true,subtree:true});
  }
  syncVisibleWorkspace();

  // Android's back navigation consumes gestures that originate at the literal
  // viewport edge. Interpret horizontal swipes *within the Studio chrome*
  // instead. Never intercept Monaco, code selection, or horizontally scrolling tabs.
  let start=null;
  const swipeStart=event=>{
    if(!compact()||event.pointerType!=='touch'||!event.isPrimary)return;
    start={id:event.pointerId,x:event.clientX,y:event.clientY};
  };
  const swipeEnd=(event,origin)=>{
    if(!start||!compact()||start.id!==event.pointerId)return;
    const dx=event.clientX-start.x,dy=event.clientY-start.y;
    start=null;
    if(Math.abs(dx)<60||Math.abs(dx)<Math.abs(dy)*1.4)return;
    if(activeDrawer){
      if((activeDrawer==='files'&&dx<0)||(activeDrawer==='actions'&&dx>0))closeDrawer();
    }else if(origin==='menus'){
      if(dx>0)showDrawer('actions');
    }else if(origin==='tools'){
      if(dx>0)setToolsOpen(true);
      else setToolsOpen(false);
    }else if(origin==='chrome'){
      showDrawer(dx>0?'files':'actions');
    }
  };
  for(const [surface,origin] of [[toolbar,'chrome'],[projectBar,'menus'],[toolsBar,'tools']]){
    if(!surface)continue;
    surface.addEventListener('pointerdown',swipeStart,{passive:true});
    surface.addEventListener('pointerup',event=>swipeEnd(event,origin),{passive:true});
    surface.addEventListener('pointercancel',()=>{start=null;},{passive:true});
  }
  for(const surface of [explorer,actions]){
    surface.addEventListener('pointerdown',swipeStart,{passive:true});
    surface.addEventListener('pointerup',event=>swipeEnd(event,'drawer'),{passive:true});
    surface.addEventListener('pointercancel',()=>{start=null;},{passive:true});
  }

  // Zoom and keyboard alternatives remain available without any gesture.
  document.getElementById('studioZoomOut')?.addEventListener('click',()=>{
    setStudioEditorFontSize(editorInstance.getOption(monaco.editor.EditorOption.fontSize)-2);
  });
  document.getElementById('studioZoomIn')?.addEventListener('click',()=>{
    setStudioEditorFontSize(editorInstance.getOption(monaco.editor.EditorOption.fontSize)+2);
  });
  const assistButton=document.getElementById('studioEditAssistToggle');
  const assistBar=document.getElementById('studioEditAssistBar');
  assistButton?.addEventListener('click',()=>{
    const opening=assistBar.classList.contains('hidden');
    assistBar.classList.toggle('hidden',!opening);
    assistButton.setAttribute('aria-expanded',String(opening));
    requestAnimationFrame(()=>editorInstance?.layout());
  });
  assistBar?.addEventListener('click',event=>{
    const command=event.target.closest('[data-studio-editor-key]')?.dataset.studioEditorKey;
    if(command)moveStudioEditorCursor(command);
  });
  resize();
}
function bindUIEvents() {
  document.getElementById("explorerContextMenu")?.addEventListener("click",event=>{
    const button=event.target.closest("[data-explorer-action]");if(button)handleExplorerContextAction(button.dataset.explorerAction);
  });
  document.addEventListener("click",event=>{if(!event.target.closest("#explorerContextMenu"))hideExplorerContextMenu();});
  document.addEventListener("contextmenu",event=>{if(!event.target.closest("#projectTree"))hideExplorerContextMenu();});
  window.addEventListener("blur",hideExplorerContextMenu);
  window.addEventListener("resize",hideExplorerContextMenu);
  document.addEventListener("scroll",hideExplorerContextMenu,true);
  document.getElementById('cancelRunBtn')?.addEventListener('click',()=>executionController?.abort());
  document.getElementById('stopDesktopBtn')?.addEventListener('click',()=>stopJavaDesktop());
  document.getElementById('stopCheerpjBtn')?.addEventListener('click',()=>stopLiveBrowserJava());
  document.getElementById('javaEngineSelect')?.addEventListener('change',event=>{
    if(cheerpjClient||executionController||javaRoutePending)return;
    discardPreparedJava();
    browserTerminalSession=false;
    javaEngine=['auto','cheerpj'].includes(event.target.value)&&currentBrowserJavaAccess().enabled?event.target.value:'judge0';
    updateOutputView();
    updateStudioTerminalStatus('ready',javaEngine==='cheerpj'?'Browser Java selected':'Ready');
  });
  window.addEventListener('adminerva:studio-assessment-context',()=>{
    if(cheerpjClient&&!currentBrowserJavaAccess().enabled)stopLiveBrowserJava(true);
    updateOutputView();
  });
  document.getElementById('sendStdinBtn')?.addEventListener('click',sendConsoleInputLine);
  document.getElementById('clearStdinBtn')?.addEventListener('click',clearConsoleInput);
  document.getElementById('stdinInput')?.addEventListener('input',()=>{
    // If the student edits the batch textarea, old replay positions no longer
    // describe its contents. Fall back to visible prompt detection.
    batchWaitingStdout='';
    batchInputAnchors=[];
  });
  document.getElementById('stdinLineInput')?.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();sendConsoleInputLine();}});
  document.getElementById('javaRunMode')?.addEventListener('change',event=>{
    javaRunMode=event.target.value==='desktop'?'desktop':'console';
    try{localStorage.setItem(JAVA_RUN_MODE_KEY,javaRunMode);}catch{}
    if(javaRunMode!=='desktop')stopJavaDesktop(true);
    if(cheerpjClient)stopLiveBrowserJava(true);
    projectStudio?.updateConfig({runMode:javaRunMode});
    updateOutputView();
  });
  const zipInput=document.getElementById('projectZipInput');
  let zipSelection=null,zipImportBusy=false;
  for(const name of ["adminerva:studio-home","adminerva:studio-ready","adminerva:school-ready","pagehide"])
    window.addEventListener(name,()=>{++zipImportEpoch;++zipExportEpoch;zipSelection=null;});
  function captureZipImportScope(){
    const uid=ownerUid(),school=guestMode?null:v4StudioBridgeState().school;
    if(!uid||(auth.currentUser?.uid||(guestMode?"public-visitor-v1":null))!==uid||practiceMode||
       examRestrictionsActive()||(school?.uid&&school.uid!==uid))return null;
    return {uid,schoolId:school?.schoolId||"",studio:projectStudio,projectId:projectStudio?.getActiveProject?.()?.id||null,
      assessmentId:activeAssessmentId(),epoch:zipImportEpoch};
  }
  function zipScopeCurrent(scope){
    const current=captureZipImportScope();
    return Boolean(scope&&current&&current.uid===scope.uid&&current.schoolId===scope.schoolId&&
      current.studio===scope.studio&&current.projectId===scope.projectId&&
      current.assessmentId===scope.assessmentId&&current.epoch===scope.epoch);
  }
  document.getElementById('importZipBtn')?.addEventListener('click',()=>zipInput?.click());
  // Both project-library and editor import buttons use this same hidden input.
  // Capture the destination before showing any OS/browser file picker.
  zipInput?.addEventListener('click',event=>{
    if(examRestrictionsActive()){event.preventDefault();return alert('Import is unavailable during this examination.');}
    const scope=captureZipImportScope();
    if(!scope||zipImportBusy){event.preventDefault();return;}
    zipSelection=scope;zipInput.value='';
    const native=window.adminervaClient;
    if(!guestMode&&["android","ios"].includes(native?.kind)){
      event.preventDefault();zipSelection=null;
      if(native.protocol!==1||native.accountUid!==scope.uid||typeof native.pickStudioZip!=="function")
        return alert("ZIP selection is unavailable in this app build. Use Adminerva in your browser.");
      zipImportBusy=true;
      void (async()=>{
        try{
          const result=await native.pickStudioZip();
          if(!zipScopeCurrent(scope))return;
          if(result?.state==="canceled")return;
          if(result?.state!=="selected")throw Error(result?.state==="invalid"?"Choose a valid ZIP no larger than 3 MB.":"The native file picker is unavailable. Try again or use your browser.");
          const data=atob(result.base64);
          if(data.length>3000000)throw Error("Import a ZIP smaller than 3 MB.");
          await importStudioZip(new Blob([Uint8Array.from(data,c=>c.charCodeAt(0))],{type:"application/zip"}),scope);
        }catch(error){if(zipScopeCurrent(scope))alert("Import failed: "+error.message);}
        finally{zipImportBusy=false;}
      })();
    }
  });
  zipInput?.addEventListener('cancel',()=>{zipSelection=null;});
  zipInput?.addEventListener('change',async event=>{
    const upload=event.target.files[0],scope=zipSelection;event.target.value='';zipSelection=null;
    if(!upload||zipImportBusy||!zipScopeCurrent(scope))return;
    zipImportBusy=true;
    try{await importStudioZip(upload,scope);}finally{zipImportBusy=false;}
  });
  async function importStudioZip(upload,scope){
    if(examRestrictionsActive())return alert('Import is unavailable during this examination.');
    if(!zipScopeCurrent(scope))return;
    try{
      if(upload.size>3000000)throw Error('Import a ZIP smaller than 3 MB.');
      const zip=await JSZip.loadAsync(upload),files={},folders=[];let size=0,bundle=null;
      const limits=projectStudio?.getLimits?.()||{maxFiles:100,maxProjectBytes:700000};
      const manifestEntry=zip.file("adminerva-project.json");
      if(manifestEntry){
        const manifestBytes=manifestEntry._data?.uncompressedSize;
        if(!Number.isFinite(manifestBytes)||manifestBytes>limits.maxProjectBytes)throw Error("Project metadata exceeds the size limit.");
        try{
          const raw=await manifestEntry.async("string");
          if(new TextEncoder().encode(raw).length>limits.maxProjectBytes)throw Error("Metadata too large");
          bundle=JSON.parse(raw);
        }catch{throw Error("adminerva-project.json is invalid or too large.");}
        if(bundle?.format!=="adminerva-project-bundle")throw Error("Unsupported Adminerva project bundle.");
      }
      for(const entry of Object.values(zip.files)){
        const raw=entry.unsafeOriginalName||entry.name;
        if(raw==="adminerva-project.json")continue;
        const path=projectPath(raw.replace(/\/$/,''));
        if(entry.dir){folders.push(path);if(folders.length>100)throw Error("The ZIP has more than 100 folders.");continue;}
        if(Object.hasOwn(files,path))throw Error("The ZIP contains duplicate paths: "+path);
        if(Object.keys(files).length>=limits.maxFiles)throw Error('Import up to '+limits.maxFiles+' files in this project.');
        // Reject oversized extracted entries before allocating their contents.
        const entryBytes=entry._data?.uncompressedSize;
        if(Number.isFinite(entryBytes)&&size+entryBytes>limits.maxProjectBytes)
          throw Error("The ZIP contains a file larger than this project tier allows.");
        const text=await entry.async('string');size+=new TextEncoder().encode(text).length;
        if(size>limits.maxProjectBytes)throw Error('This ZIP exceeds the project size limit.');
        files[path]=text;
      }
      if(!Object.keys(files).length)throw Error('No source files found in this ZIP.');
      const bundleLabel=bundle?" with its Adminerva DB/design data":"";
      const hasProject=Boolean(projectStudio?.getActiveProject?.());
      const message=projectStudio&&!hasProject
        ?'Create a new project from '+Object.keys(files).length+' imported files'+bundleLabel+'?'
        :'Replace this project\'s editor with '+Object.keys(files).length+' imported files'+bundleLabel+'? The current code will be kept in Undo Restore.';
      if(!zipScopeCurrent(scope)||!confirm(message)||!zipScopeCurrent(scope))return;
      const inferredLang=Object.keys(files).some(path=>path.endsWith(".java"))?"java":
        Object.keys(files).some(path=>path.endsWith(".py"))?"python":
        Object.keys(files).some(path=>/\.html?$/i.test(path))?"web":
        Object.keys(files).some(path=>path.endsWith(".cs"))?"csharp":
        Object.keys(files).some(path=>/\.(cpp|cc|cxx)$/i.test(path))?"cpp":
        Object.keys(files).some(path=>path.endsWith(".dart"))?"dart":currentLang;
      const nextLang=bundle?.lang||(projectStudio&&!hasProject?inferredLang:currentLang);
      const order=Object.keys(files);
      const preferred=bundle?.entry&&Object.hasOwn(files,bundle.entry)?bundle.entry:(Object.hasOwn(files,"Main.java")?"Main.java":order[0]);
      const imported={lang:nextLang,files,folders,fileOrder:order,activeFilename:preferred,projectOrder:[...folders,...order]};
      if(projectStudio){
        if(!zipScopeCurrent(scope))throw Error('The active account, school, project or exam policy changed. Import cancelled.');
        if(hasProject&&!persistWorkspace())throw Error("Could not save current project. Export a ZIP before importing.");
        projectStudio.importZipWorkspace(imported,bundle);
      }else if(!zipScopeCurrent(scope)||!window.adminervaRestorePlayground({...currentState(),...imported}))
        throw Error("The current draft could not be backed up. Export it first.");
    }catch(error){if(zipScopeCurrent(scope))alert('Import failed: '+error.message);}
  }
  document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void saveProjectToCloud();}if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();document.getElementById('runBtn')?.click();}});
  // Optional controls can be omitted in the guest interface.
  document
    .getElementById("languageSelect")
    ?.addEventListener("change", (e) => {
      const nextLang=e.target.value;
      if(projectStudio?.getActiveProject()){e.target.value=currentLang;return;}
      if(nextLang===currentLang)return;
      if(!persistWorkspace()) {
        e.target.value=currentLang;
        return alert("Current code was not saved. Export ZIP before changing languages.");
      }
      loadLocalWorkspace(nextLang);
    });
  document.getElementById("runBtn")?.addEventListener("click",()=>void executeCode().catch(error=>{console.warn('Studio run failed',error);updateStudioTerminalStatus('error','Run failed · retry');}));
  document.getElementById("exportZipBtn")?.addEventListener("click",()=>{
    const task=()=>exportZIP();
    if(typeof window.withLoading==="function")void window.withLoading("Preparing project ZIP…",task,{button:document.getElementById("exportZipBtn")});
    else void task();
  });
  async function saveProjectToCloud(){
    const button=document.getElementById('saveProjectBtn');
    if(button?.disabled)return;
    if(!persistWorkspace()){alert("Save failed. Please export a ZIP before leaving this page.");return;}
    if(!guestMode&&!practiceMode&&projectStudio?.getActiveProject()){
      const projectId=projectStudio.getActiveProject().id;
      if(button)button.disabled=true;
      try{
        const saved=await projectStudio.flushCloudSaves({projectId});
        if(!saved) return; // The project controller keeps the actual cloud failure detail.
      }catch(error){
        console.warn('Studio save could not complete',error);
        if(projectStudio?.getActiveProject()?.id===projectId)showSaveStatus('Cloud confirmation unavailable · retry Save',true);
      }finally{if(button)button.disabled=false;}
    }
  }
  document.getElementById("saveProjectBtn")?.addEventListener("click",()=>void saveProjectToCloud());
  document
    .getElementById("loadProjectBtn")
    ?.addEventListener("click", () => {
      if(examRestrictionsActive())return alert('Older drafts are unavailable during this examination.');
      if(workspaceDirty && !confirm("Discard unsaved editor changes and reload the last saved local draft?"))return;
      loadLocalWorkspace(currentLang);
    });
  document.getElementById("legacyImportBtn")?.addEventListener("click", window.adminervaImportLegacyPlayground);
  document.getElementById("undoRestoreBtn")?.addEventListener("click", window.adminervaUndoPlaygroundRestore);
  document
    .getElementById("snapshotBtn")
    ?.addEventListener("click",()=>{
      const task=()=>shareSnapshot();
      if(typeof window.withLoading==="function")void window.withLoading("Sharing project snapshot…",task);
      else void task();
    });
  document.getElementById("aiTutorBtn")?.addEventListener("click",()=>void askMinerva().catch(error=>{console.warn('Minerva unavailable',error);alert('Minerva could not load. Retry when connected.');}));

  const formatButton=document.getElementById("formatBtn");
  if(formatButton){
    formatButton.title="Format current file · Shift+Alt+F";
    formatButton.setAttribute("aria-label","Format current source file");
    formatButton.addEventListener("click",()=>void formatCurrentStudioFile());
  }
  editorInstance.addAction({
    id:"adminerva.formatCurrentFile",label:"Format current file (Adminerva)",
    keybindings:[monaco.KeyMod.Shift|monaco.KeyMod.Alt|monaco.KeyCode.KeyF],
    precondition:"editorWritable",run:()=>formatCurrentStudioFile()
  });

  document.getElementById("resetBtn")?.addEventListener("click", () => {
    if(examRestrictionsActive())return alert('Reset is unavailable during this examination.');
    const named=projectStudio?.getActiveProject();
    const assessment=named?.assessment?.provisionedBy==="assessment-launch";
    const message=assessment
      ?"Reset this assessment starter? This will permanently replace the current project files with the starter assigned by the assessment. Export a ZIP first if you need the current work."
      :named
        ?"Reset this project to its original template? Export a ZIP first if you need the current files, database, or design artifacts."
        :"Reset this language's files?";
    if (confirm(message)) {
      if(!persistWorkspace())return alert("Current draft could not be saved. Export ZIP first.");
      try{
        if(named){
          if(projectStudio?.hasUnbackedActiveProject?.())throw Error("The current draft has no device backup. Confirm cloud saving or export ZIP before resetting.");
          if(projectStudio?.resetToTemplate?.()){workspaceDirty=false;return;}
          throw Error("The named project could not be reset.");
        }
        createWorkspace(currentLang);
        triggerAutoSave();
      }catch(error){alert("Reset stopped: "+(error?.message||"Try again."));}
    }
  });

  document.getElementById("clearConsoleBtn")?.addEventListener("click", () => {
    const cout = document.getElementById("consoleOutput");
    if (cout) cout.textContent = "";
  });

  document.getElementById("consoleTab")?.addEventListener("click",()=>activateOutputTab('console'));
  document.getElementById("previewTab")?.addEventListener("click",()=>activateOutputTab('web'));
  document.getElementById("desktopTab")?.addEventListener("click",()=>activateOutputTab('desktop'));
}

function updateOutputView() {
  const modeSelect=document.getElementById('javaRunMode'),modeLabel=document.getElementById('javaRunModeLabel'),runBtn=document.getElementById('runBtn');
  const isJava=currentLang==='java',desktop=isJavaDesktopMode();
  modeSelect?.classList.toggle('hidden',!isJava);
  modeLabel?.classList.toggle('hidden',!isJava);
  if(modeSelect){
    modeSelect.value=javaRunMode;
    const assessmentManaged=assessmentRuntimeManaged();
    const runtimeLocked=Boolean(executionController||studioRuntimeIntegration?.locked?.()||cheerpjClient||javaRoutePending);
    modeSelect.disabled=runtimeLocked;
    modeSelect.title=assessmentManaged
      ?"Choose how to run this Java project for testing. The assessment requirements still apply."
      :"Choose how Java should run";
  }
  const engineSelect=document.getElementById('javaEngineSelect'),engineLabel=document.getElementById('javaEngineLabel');
  const showEngine=isJava&&!desktop&&currentBrowserJavaAccess().enabled;
  if(!showEngine){if(cheerpjClient)stopLiveBrowserJava(true);browserTerminalSession=false;if(javaEngine==='cheerpj')javaEngine='auto';}
  engineSelect?.classList.toggle('hidden',!showEngine);
  engineLabel?.classList.toggle('hidden',!showEngine);
  if(engineSelect){engineSelect.value=javaEngine;engineSelect.disabled=Boolean(executionController||cheerpjClient||javaRoutePending||studioRuntimeIntegration?.locked?.());}
  browserJavaNotice();
  scheduleJavaPreparation();
  document.getElementById('stdinHistoryDisclosure')?.classList.toggle('hidden',showEngine&&(javaEngine==='cheerpj'||browserTerminalSession));
  if(!cheerpjClient&&!executionController&&!javaRoutePending){
    const liveReady=showEngine&&(javaEngine==='cheerpj'||browserTerminalSession)&&!studioRuntimeIntegration?.enabled;
    const send=document.getElementById('sendStdinBtn'),line=document.getElementById('stdinLineInput');
    if(send)send.disabled=liveReady;
    if(line){
      line.disabled=liveReady;
      line.placeholder=liveReady?'Click Run to start live Java input':'Type a response and press Enter';
    }
  }
  if(runBtn){
    runBtn.textContent=desktop?'▶ Launch':'▶ Run';
    runBtn.title=desktop?'Compile and launch desktop app · Ctrl+Enter':'Run · Ctrl+Enter';
  }

  document.getElementById('consoleTab')?.classList.remove('hidden');
  if(currentLang==='web'){
    stopJavaDesktop(true);
    document.getElementById('previewTab')?.classList.remove('hidden');
    document.getElementById('desktopTab')?.classList.add('hidden');
    document.getElementById('stdinContainer')?.classList.add('hidden');
    activateOutputTab('web');
  }else if(desktop){
    document.getElementById('previewTab')?.classList.add('hidden');
    document.getElementById('desktopTab')?.classList.remove('hidden');
    document.getElementById('stdinContainer')?.classList.add('hidden');
    activateOutputTab('desktop');
  }else{
    stopJavaDesktop(true);
    document.getElementById('previewTab')?.classList.add('hidden');
    document.getElementById('desktopTab')?.classList.add('hidden');
    document.getElementById('stdinContainer')?.classList.remove('hidden');
    activateOutputTab('console');
  }
}

function initResizer() {
  const resizer = document.getElementById("dragResizer");
  const leftPane = document.getElementById("editorPane");
  const rightPane = document.getElementById("outputPane");
  const container = document.getElementById("workspaceContainer");
  let isDragging = false;

  if (!resizer) return;

  resizer.addEventListener("mousedown", () => {
    isDragging = true;
    document.body.style.cursor = "col-resize";
    if (currentLang === "web")
      document.getElementById("executionOverlay")?.classList.remove("hidden");
  });

  document.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const containerRect = container.getBoundingClientRect();
    let newLeftWidth =
      ((e.clientX - containerRect.left) / containerRect.width) * 100;

    if (newLeftWidth < 20) newLeftWidth = 20;
    if (newLeftWidth > 80) newLeftWidth = 80;

    leftPane.style.width = `${newLeftWidth}%`;
    rightPane.style.width = `calc(${100 - newLeftWidth}% - 8px)`;
    if (editorInstance) editorInstance.layout();
  });

  document.addEventListener("mouseup", () => {
    if (isDragging) {
      isDragging = false;
      document.body.style.cursor = "default";
      if (currentLang === "web")
        document.getElementById("executionOverlay")?.classList.add("hidden");
    }
  });
}

function escapeHTML(str) {
  if (!str) return "";
  return String(str).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[m],
  );
}
