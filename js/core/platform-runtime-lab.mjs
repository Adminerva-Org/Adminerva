import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {CheerpjStudioClient,CHEERPJ_STUDIO_RUNNER_URL,validateCheerpjRunnerUrl} from "../student/cheerpj-studio-client.mjs?v=3";
import {CHEERPJ_STUDIO_ROLLOUT} from "../student/cheerpj-studio-rollout.mjs?v=2";
import {evaluateLabBrowserAccess,browserFixtureVerdict} from "./platform-runtime-lab-policy.mjs?v=2";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformRuntimeLab"),$=id=>document.getElementById(id);
import {FIXTURES} from "./platform-runtime-lab-fixtures.mjs?v=1";
import {installSchoolJavaRollout} from "./platform-school-java-rollout.mjs?v=2";
const rollout=installSchoolJavaRollout({app,auth});
const BASE="http://127.0.0.1:47831";
let epoch=0,owner="",ready=false,connected=false,busy=false,browserAllowed=false,client=null,abort=null,browserRunning=false,browserCapture="",browserStartedAt=0,stageTimer=null,trace=[];
const valid=()=>ready&&owner&&auth.currentUser?.uid===owner;
const status=s=>{$("rtl-status").textContent=s;};
const output=s=>{const box=$("rtl-output");box.textContent=String(s).slice(0,131072);box.scrollTop=box.scrollHeight;};
function markStage(message){
 const line="+"+Math.round(performance.now()-browserStartedAt)+" ms · "+String(message).slice(0,500);
 trace.push(line);if(trace.length>24)trace.shift();$("rtl-trace").textContent=trace.join("\n");
}
function clearStageTimer(){clearTimeout(stageTimer);stageTimer=null;}
function watchStage(active,state){clearStageTimer();if(state==="running")return;stageTimer=setTimeout(()=>{if(client===active&&valid())active.fail("No progress during "+state+" for 120 seconds. Retry or inspect runtime diagnostics.");},120000);}
function controls(){$("rtl-fixture").disabled=!valid()||busy;$("rtl-check").disabled=!valid()||busy;$("rtl-run").disabled=!valid()||busy||!connected;$("rtl-browser-run").disabled=!valid()||busy||!browserAllowed;$("rtl-stop").disabled=!client;$("rtl-send").disabled=!browserRunning||!client;$("rtl-stdin").disabled=!browserRunning||!client;}
function showFixture(){
 const f=FIXTURES[$("rtl-fixture").value];if(!f)return;
 const host=$("rtl-files");host.replaceChildren();
 const show=name=>{$("rtl-path").textContent=name;$("rtl-source").textContent=f.files[name];for(const item of host.children)item.setAttribute("aria-pressed",String(item.dataset.file===name));};
 for(const name of Object.keys(f.files)){const b=document.createElement("button");b.type="button";b.dataset.file=name;b.textContent=name;b.addEventListener("click",()=>show(name));host.append(b);}
 show(Object.keys(f.files)[0]);$("rtl-input").textContent=f.input?"Scanner test: enter 21 in the terminal (expected 42). Native test uses preset input.":"Expected: "+(f.compileError?"compiler error":f.expected);controls();
}
function renderReport(report,fixture){
 if(!report||report.fixture!==fixture||typeof report.passed!=="boolean"||!["compile","execute"].includes(report.stage))throw Error("Unexpected local result");
 const lines=["[Local Java] "+fixture,"Compiler exit: "+String(report.compile?.code??"unknown")];
 for(const [label,part] of [["Compiler",report.compile],["Program",report.execution]]){
  if(!part)continue;if(label==="Program")lines.push("Program exit: "+String(part.code??"unknown"));
  if(part.stdout)lines.push(part.stdout);if(part.stderr)lines.push(label+" diagnostics:\n"+part.stderr);if(part.reason)lines.push(label+" status: "+part.reason);
 }
 lines.push("","Test: "+(report.passed?"PASS":"FAIL")+" · "+String(report.elapsedMs??"—")+" ms");output(lines.join("\n"));
}
function reset(){rollout.reset();clearStageTimer();trace=[];$("rtl-trace").textContent="No browser run yet.";abort?.abort();abort=null;client?.dispose();client=null;browserRunning=false;browserCapture="";$("rtl-stdin").value="";owner="";ready=false;connected=false;busy=false;browserAllowed=false;$("rtl-content").hidden=true;$("rtl-local").textContent="Optional native bridge not checked";output("No test yet.");controls();}
async function local(path,options={}){
 const r=await fetch(BASE+path,{...options,mode:"cors",credentials:"omit",cache:"no-store",redirect:"error",signal:abort.signal});
 if(!r.ok)throw Error("Local bridge request failed");return r.json();
}
async function check(){if(!valid()||busy)return;const turn=epoch;busy=true;controls();abort=new AbortController();const controller=abort,timer=setTimeout(()=>controller.abort(),5000);try{const r=await local("/health");if(turn!==epoch)return;connected=r.protocol===1&&r.mode==="fixed_synthetic_only"&&!r.busy;$("rtl-local").textContent=connected?"Bridge connected · fixed tests":"Bridge incompatible or busy";}catch{if(turn===epoch){connected=false;$("rtl-setup").open=true;$("rtl-local").textContent="Not connected. Open Local runtime setup below; start the bridge on this computer and check browser local-network permission.";}}finally{clearTimeout(timer);if(turn===epoch){busy=false;abort=null;controls();}}}
async function run(){if(!valid()||busy||!connected)return;const turn=epoch;busy=true;controls();status("Authorizing fixed test…");output("Running on this computer…");abort=new AbortController();const controller=abort,timer=setTimeout(()=>controller.abort(),45000);
 try{const fixture=$("rtl-fixture").value;const result=(await api({action:"issue",fixture})).data;if(turn!==epoch||!valid())return;status("Compiling and executing locally…");const report=await local("/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({grant:result.grant})});if(turn!==epoch||!valid())return;renderReport(report,fixture);status(report.passed?"Local test passed":"Local test failed — inspect output");}
 catch{if(turn===epoch){status("Local test not confirmed. Check bridge, JDK and browser network permission; then retry.");output("No confirmed result.");}}finally{clearTimeout(timer);if(turn===epoch){busy=false;abort=null;controls();}}}
function browserInput(e){
 e.preventDefault();if(!valid()||!browserRunning||!client)return;
 const value=$("rtl-stdin").value;if(!client.sendLine(value))return;
 $("rtl-stdin").value="";
}
async function browserRun(){
 if(!valid()||busy||!browserAllowed)return;
 const turn=epoch,fixture=$("rtl-fixture").value,f=FIXTURES[fixture];if(!f)return;
 busy=true;browserRunning=false;browserCapture="";browserStartedAt=performance.now();trace=[];markStage("Checking platform authority");$("rtl-stdin").value="";controls();output("");status("Checking current platform authority…");
 try{
  const approval=(await api({action:"status"})).data;if(turn!==epoch||!valid())return;
  if(!evaluateLabBrowserAccess({approval,mode:CHEERPJ_STUDIO_ROLLOUT.mode,runnerReady:Boolean(validateCheerpjRunnerUrl(CHEERPJ_STUDIO_RUNNER_URL))}).enabled){browserAllowed=false;throw Error("Developer evaluation not authorized");}
  const active=new CheerpjStudioClient({onEvent:event=>{
   if(turn!==epoch||!valid()||client!==active)return;
   if(event.type==="output"){browserCapture=(browserCapture+event.text).slice(0,131072);output(browserCapture);}
   if(event.type==="status"){markStage(event.state+" · "+event.message);watchStage(active,event.state);browserRunning=event.state==="running";status(event.message);controls();if(browserRunning&&f.input)$("rtl-stdin").focus();}
   if(["finished","error","stopped"].includes(event.type)){
    clearStageTimer();markStage(event.type+(event.type==="finished"?" · exit "+String(event.code??"unknown"):event.message?" · "+event.message:""));browserRunning=false;client=null;busy=false;
    if(event.type==="finished"){
     const verdict=browserFixtureVerdict(f,event,browserCapture);
     output(browserCapture+"\n\n[Browser Java] "+verdict+" · exit "+String(event.code??"unknown")+" · "+Math.round(performance.now()-browserStartedAt)+" ms");
     status(verdict==="PASS"?"Browser-local test passed":verdict==="CHECK"?"Program finished; output differs from expected 42.":"Browser-local test failed");
    }else{status(event.message||"Stopped");output(browserCapture+"\n["+(event.message||"Stopped")+"]");}
    controls();
   }
  }});
  client=active;active.start({files:f.files,entry:"Main.java"});controls();
 }catch(error){if(turn===epoch){clearStageTimer();markStage("Start failed · "+String(error?.message||"unavailable"));client?.dispose();client=null;busy=false;browserRunning=false;status("Browser runtime could not start.");output(String(error?.message||"Execution unavailable").slice(0,500));controls();}}
}
$("rtl-input-form").addEventListener("submit",browserInput);
$("rtl-fixture").addEventListener("change",showFixture);$("rtl-clear").addEventListener("click",()=>output(""));$("rtl-check").addEventListener("click",check);$("rtl-run").addEventListener("click",run);$("rtl-browser-run").addEventListener("click",browserRun);$("rtl-stop").addEventListener("click",()=>client?.stop());
onAuthStateChanged(auth,async user=>{const turn=++epoch;reset();if(!user?.emailVerified){status("Verified Platform Administrator access required.");return;}try{const result=(await api({action:"status"})).data;if(turn!==epoch||auth.currentUser?.uid!==user.uid||result.enabled!==true)return;owner=user.uid;ready=true;const access=evaluateLabBrowserAccess({approval:result,mode:CHEERPJ_STUDIO_ROLLOUT.mode,runnerReady:Boolean(validateCheerpjRunnerUrl(CHEERPJ_STUDIO_RUNNER_URL))});browserAllowed=access.enabled;$("rtl-browser-status").textContent=access.enabled?"Developer evaluation available.":access.reason;$("rtl-content").hidden=false;void rollout.load();$("rtl-fixture").value="hello";showFixture();status("Ready to test · experimental browser execution");controls();}catch{if(turn===epoch)status("Platform Administrator authorization failed.");}});
window.addEventListener("pagehide",()=>{++epoch;reset();});
