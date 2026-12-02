import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {CheerpjStudioClient,CHEERPJ_STUDIO_RUNNER_URL,validateCheerpjRunnerUrl} from "../student/cheerpj-studio-client.mjs?v=3";
import {CHEERPJ_STUDIO_ROLLOUT} from "../student/cheerpj-studio-rollout.mjs?v=2";
import {evaluateLabBrowserAccess} from "./platform-runtime-lab-policy.mjs?v=1";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformRuntimeLab"),$=id=>document.getElementById(id);
import {FIXTURES} from "./platform-runtime-lab-fixtures.mjs?v=1";
const BASE="http://127.0.0.1:47831";
let epoch=0,owner="",ready=false,connected=false,busy=false,browserAllowed=false,client=null,abort=null;
const valid=()=>ready&&owner&&auth.currentUser?.uid===owner;
const status=s=>{$("rtl-status").textContent=s;};
const output=s=>{$("rtl-output").textContent=String(s).slice(0,131072);};
function controls(){$("rtl-fixture").disabled=!valid()||busy;$("rtl-check").disabled=!valid()||busy;$("rtl-run").disabled=!valid()||busy||!connected;$("rtl-browser-run").disabled=!valid()||busy||!browserAllowed||$("rtl-fixture").value!=="hello";$("rtl-stop").disabled=!client;}
function showFixture(){
 const f=FIXTURES[$("rtl-fixture").value];if(!f)return;
 const host=$("rtl-files");host.replaceChildren();
 const show=name=>{$("rtl-path").textContent=name;$("rtl-source").textContent=f.files[name];for(const item of host.children)item.setAttribute("aria-pressed",String(item.dataset.file===name));};
 for(const name of Object.keys(f.files)){const b=document.createElement("button");b.type="button";b.dataset.file=name;b.textContent=name;b.addEventListener("click",()=>show(name));host.append(b);}
 show(Object.keys(f.files)[0]);$("rtl-input").textContent=f.input?"Batch input: "+JSON.stringify(f.input):"Batch input: none";controls();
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
function reset(){abort?.abort();abort=null;client?.dispose();client=null;owner="";ready=false;connected=false;busy=false;browserAllowed=false;$("rtl-content").hidden=true;$("rtl-local").textContent="Not checked";output("No test yet.");controls();}
async function local(path,options={}){
 const r=await fetch(BASE+path,{...options,mode:"cors",credentials:"omit",cache:"no-store",redirect:"error",signal:abort.signal});
 if(!r.ok)throw Error("Local bridge request failed");return r.json();
}
async function check(){if(!valid()||busy)return;const turn=epoch;busy=true;controls();abort=new AbortController();const controller=abort,timer=setTimeout(()=>controller.abort(),5000);try{const r=await local("/health");if(turn!==epoch)return;connected=r.protocol===1&&r.mode==="fixed_synthetic_only"&&!r.busy;$("rtl-local").textContent=connected?"Bridge connected · fixed tests":"Bridge incompatible or busy";}catch{if(turn===epoch){connected=false;$("rtl-setup").open=true;$("rtl-local").textContent="Not connected. Open Local runtime setup below; start the bridge on this computer and check browser local-network permission.";}}finally{clearTimeout(timer);if(turn===epoch){busy=false;abort=null;controls();}}}
async function run(){if(!valid()||busy||!connected)return;const turn=epoch;busy=true;controls();status("Authorizing fixed test…");output("Running on this computer…");abort=new AbortController();const controller=abort,timer=setTimeout(()=>controller.abort(),45000);
 try{const fixture=$("rtl-fixture").value;const result=(await api({action:"issue",fixture})).data;if(turn!==epoch||!valid())return;status("Compiling and executing locally…");const report=await local("/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({grant:result.grant})});if(turn!==epoch||!valid())return;renderReport(report,fixture);status(report.passed?"Local test passed":"Local test failed — inspect output");}
 catch{if(turn===epoch){status("Local test not confirmed. Check bridge, JDK and browser network permission; then retry.");output("No confirmed result.");}}finally{clearTimeout(timer);if(turn===epoch){busy=false;abort=null;controls();}}}
async function browserRun(){if(!valid()||busy||!browserAllowed)return;const turn=epoch;busy=true;controls();output("");status("Checking current platform authority…");try{const approval=(await api({action:"status"})).data;if(turn!==epoch||!valid())return;if(!evaluateLabBrowserAccess({approval,mode:CHEERPJ_STUDIO_ROLLOUT.mode,runnerReady:Boolean(validateCheerpjRunnerUrl(CHEERPJ_STUDIO_RUNNER_URL))}).enabled){browserAllowed=false;throw Error("Developer evaluation not authorized");}client=new CheerpjStudioClient({onEvent:event=>{if(turn!==epoch||!valid())return;if(event.type==="output")output($("rtl-output").textContent+event.text);if(event.type==="status")status(event.message);if(["finished","error","stopped"].includes(event.type)){status(event.type==="finished"?"Browser test finished · exit "+event.code:event.message||"Stopped");client=null;busy=false;controls();}}});client.start({files:FIXTURES.hello.files,entry:"Main.java"});controls();}catch{if(turn===epoch){client?.dispose();client=null;busy=false;status("Browser runtime not available.");controls();}}}
$("rtl-fixture").addEventListener("change",showFixture);$("rtl-clear").addEventListener("click",()=>output(""));$("rtl-check").addEventListener("click",check);$("rtl-run").addEventListener("click",run);$("rtl-browser-run").addEventListener("click",browserRun);$("rtl-stop").addEventListener("click",()=>client?.stop());
onAuthStateChanged(auth,async user=>{const turn=++epoch;reset();if(!user?.emailVerified){status("Verified Platform Administrator access required.");return;}try{const result=(await api({action:"status"})).data;if(turn!==epoch||auth.currentUser?.uid!==user.uid||result.enabled!==true)return;owner=user.uid;ready=true;const access=evaluateLabBrowserAccess({approval:result,mode:CHEERPJ_STUDIO_ROLLOUT.mode,runnerReady:Boolean(validateCheerpjRunnerUrl(CHEERPJ_STUDIO_RUNNER_URL))});browserAllowed=access.enabled;$("rtl-browser-status").textContent=access.enabled?"Developer evaluation available.":access.reason;$("rtl-content").hidden=false;$("rtl-fixture").value="hello";showFixture();status("Ready");controls();}catch{if(turn===epoch)status("Platform Administrator authorization failed.");}});
window.addEventListener("pagehide",()=>{++epoch;reset();});
