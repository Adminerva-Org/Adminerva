#!/usr/bin/env node
// Owner-operated, one-shot Git preflight / separate checkout. No model, shell, source repository write,
// provider key, Firebase Admin credential, source upload, or git network operation.
import {execFileSync} from "node:child_process";
import {existsSync,realpathSync,mkdtempSync,rmSync} from "node:fs";
import {devNull,tmpdir} from "node:os";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
const ENDPOINT="https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/platformAgencyWorker";
const ORIGINS=new Set(["https://github.com/adminerva-org/adminerva","https://github.com/adminerva-org/adminerva.git","git@github.com:adminerva-org/adminerva.git","ssh://git@github.com/adminerva-org/adminerva.git"]);
const SHA=/^[a-f0-9]{40}$/;
const baseEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>["PATH","SYSTEMROOT","WINDIR","TEMP","TMP","TMPDIR"].includes(key.toUpperCase())));
function gitRunner(cwd,timeout=4000,deadline=Infinity){
 return (args,optional=false)=>{
   try{const remaining=deadline-Date.now();if(remaining<=0)throw Error("Worker deadline elapsed.");return execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false","-c","core.hooksPath="+devNull,...args],{cwd,env:{...baseEnv(),GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:devNull,GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0",LC_ALL:"C"},encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:Math.min(timeout,remaining),maxBuffer:1024*1024,windowsHide:true}).trim();}
   catch(e){if(optional&&e.status===1)return null;throw Error("Git inspection failed.");}
 };
}
export function inspectCheckout(directory=process.cwd(),{run,now=Date.now}={}){
 const start=now(),data={outcome:"git_failed",headSha:null,cachedMainSha:null,clean:null,onMain:null,elapsedMs:0};
 try{
   const cwd=realpathSync(resolve(directory)),git=run||gitRunner(cwd);
   const top=realpathSync(git(["rev-parse","--show-toplevel"]));
   const remote=git(["config","--local","--get","remote.origin.url"],true);
   if(top!==cwd||!remote||!ORIGINS.has(remote.toLowerCase())){data.outcome="wrong_repository";return data;}
   // Refuse external clean filters and submodules before inspecting status.
   // Only run this on a checkout the operator has inspected and trusts.
   if(git(["config","--get-regexp","^filter\\."],true)||existsSync(resolve(cwd,".gitmodules"))||/^160000 /m.test(git(["ls-files","--stage"]))){data.outcome="unsupported_git_config";return data;}
   const head=git(["rev-parse","--verify","HEAD"]);
   if(!SHA.test(head))return data;
   data.headSha=head;
   data.onMain=git(["symbolic-ref","--quiet","--short","HEAD"],true)==="main";
   let main=null;try{main=git(["rev-parse","--verify","refs/remotes/origin/main"]);}catch{}
   if(SHA.test(main||""))data.cachedMainSha=main;
   data.clean=git(["status","--porcelain=v1","--untracked-files=normal","--ignore-submodules=all"])==="";
   data.outcome=!data.clean?"dirty_checkout":!data.cachedMainSha?"no_cached_main":"ready";
   return data;
 }catch{return data;}
 finally{data.elapsedMs=Math.min(45000,Math.max(0,Math.round(now()-start)));}
}
// Separate repository, not a linked worktree: no shared index, refs, config or object alternates.
// No remote is configured. Fetch only the pinned cached main commit from the inspected local repository.
export function prepareWorkspace(directory,baseSha,{tempRoot=tmpdir(),now=Date.now}={}){
 const start=now(),receipt={outcome:"workspace_failed",baseSha,elapsedMs:0};let workspace=null,success=false;
 try{
   if(!SHA.test(baseSha||""))throw Error("Invalid base.");
   const checked=inspectCheckout(directory);if(checked.outcome!=="ready"){receipt.outcome="preflight_required";return {receipt,workspace:null};}
   if(checked.cachedMainSha!==baseSha){receipt.outcome="base_mismatch";return {receipt,workspace:null};}
   const source=realpathSync(resolve(directory));
   // Refuse symlinks/submodules in the pinned tree, even if absent in the active checkout.
   const deadline=Date.now()+Math.max(1,85000-(now()-start));const sourceGit=gitRunner(source,4000,deadline);if(/^(?:120000|160000) /m.test(sourceGit(["ls-tree","-r",baseSha])))return {receipt,workspace:null};
   workspace=mkdtempSync(resolve(tempRoot,"adminerva-agency-"));const git=gitRunner(workspace,20000,deadline);
   git(["init","--template="]);git(["-c","protocol.file.allow=always","-c","fetch.fsckObjects=true","fetch","--no-tags","--depth=1","--no-recurse-submodules",source,baseSha]);
   if(git(["rev-parse","--verify","FETCH_HEAD"])!==baseSha)throw Error("Base mismatch.");
   git(["checkout","--detach",baseSha]);
   if(git(["rev-parse","HEAD"])!==baseSha||git(["status","--porcelain=v1"])!==""||git(["remote"])!=="")throw Error("Workspace verification failed.");
   success=true;receipt.outcome="prepared";return {receipt,workspace};
 }catch{return {receipt,workspace:null};}
 finally{receipt.elapsedMs=Math.min(90000,Math.max(0,Math.round(now()-start)));if(workspace&&!success)try{rmSync(workspace,{recursive:true,force:true});}catch{}}
}
export async function callWorker(data,{fetchImpl=fetch}={}){
 const res=await fetchImpl(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data}),redirect:"error",signal:AbortSignal.timeout(8000)});
 const json=await res.json().catch(()=>null);
 if(!res.ok||json?.error||!json?.result)throw Error("Worker request rejected or unavailable. Refresh Headquarters before retrying; never rerun a model request on a lost acknowledgment.");
 return json.result;
}
export function hiddenPrompt(){
 if(!process.stdin.isTTY||!process.stdin.setRawMode)throw Error("Use an interactive terminal. Never put the credential in a command, file, or environment variable.");
 return new Promise((done,reject)=>{
   let value="";
   const finish=(error)=>{process.stdin.removeListener("data",read);process.stdin.setRawMode(false);process.stdin.pause();process.stderr.write("\n");error?reject(error):done(value);value="";};
   const read=buffer=>{for(const ch of buffer.toString("utf8")){
     if(ch==="\u0003"){finish(Error("Cancelled."));return;}
     if(ch==="\r"||ch==="\n"){finish();return;}
     if(ch==="\u007f"||ch==="\b"){value=value.slice(0,-1);continue;}
     if(/[a-zA-Z0-9_.-]/.test(ch)&&value.length<150)value+=ch;
   }};
   process.stderr.write("Paste the one-time worker credential (hidden), then Enter: ");
   process.stdin.setRawMode(true);process.stdin.on("data",read);process.stdin.resume();
 });
}
async function main(){
 if(process.argv.length!==2)throw Error("Run node scripts/agency-worker.mjs from the trusted Adminerva repository root. No arguments or credential files are accepted.");
 console.log("Adminerva local worker · Git preflight / workspace preparation · no AI invocation");
 const credential=await hiddenPrompt();
 if(!/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/i.test(credential))throw Error("Invalid worker credential.");
 const claim=await callWorker({action:"claim",credential});
 if(claim.state!=="claimed"||!["git_preflight","workspace_prepare"].includes(claim.kind)||claim.additionalAiBudgetPhp!==0)throw Error("Unexpected worker scope. Stopped.");
 const prepared=claim.kind==="workspace_prepare"?prepareWorkspace(process.cwd(),claim.baseSha):null;
 const receipt=prepared?prepared.receipt:inspectCheckout();
 if(prepared?.workspace)console.log("Local isolated checkout (no remote configured): "+prepared.workspace);
 let result;
 try{result=await callWorker({action:"complete",credential,receipt});}
 catch{result=await callWorker({action:"complete",credential,receipt});}
 if(result.state!=="completed")throw Error("Receipt was not acknowledged. Refresh Headquarters.");
 console.log("Worker reported: "+receipt.outcome+". Refresh Headquarters. No AI task was executed.");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error("Preflight stopped or connection unavailable. Refresh Headquarters; revoke the grant if necessary. No AI task was executed.");process.exitCode=1;});
