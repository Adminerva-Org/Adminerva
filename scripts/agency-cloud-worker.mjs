#!/usr/bin/env node
// Private owner-controlled Linux VM only. NOT a hosted multi-user OAuth service.
// No cloud provisioning, billing changes, API keys, token upload or public ingress.
import {randomUUID} from "node:crypto";
import {mkdirSync,lstatSync,fstatSync,openSync,closeSync,readFileSync,writeFileSync,renameSync,rmSync,constants} from "node:fs";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";
import {exchange,receiveAuthorization,metadataDirectory,readMetadata,writeMetadata,refreshPlanSession,modelCatalog,revoke,runConnectedSession,executePairedReview} from "./agency-chatgpt.mjs";
import {hiddenPrompt,callWorker} from "./agency-worker.mjs";
const HOST=/^urn:uuid:[a-f0-9-]{36}$/,CLIENT=/^oaiapp_[a-zA-Z0-9_-]{1,160}$/,SUB=/^[a-zA-Z0-9_-]{43}$/,LABEL=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
const CAP=/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/i;
const LIMIT=65536;
const fail=()=>{throw Error("Private VM credential or host check failed.");};
function checkPrivate(stat,kind){
 if(stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||(kind==="directory"?!stat.isDirectory():!stat.isFile()||stat.nlink!==1||stat.size>LIMIT))fail();
}
export function privateDirectory(dir){
 if(process.platform==="win32"||typeof process.getuid!=="function"||process.getuid()===0)throw Error("VM mode requires a private POSIX user account.");
 mkdirSync(dir,{recursive:true,mode:0o700});checkPrivate(lstatSync(dir),"directory");return dir;
}
export function readPrivate(path){
 let fd;try{
   fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const stat=fstatSync(fd);checkPrivate(stat,"file");const raw=readFileSync(fd,"utf8");if(Buffer.byteLength(raw)>LIMIT)fail();return JSON.parse(raw);
 }catch(e){if(e.code==="ENOENT")return null;throw e;}
 finally{if(fd!==undefined)closeSync(fd);}
}
export function writePrivate(path,value){
 const raw=JSON.stringify(value);if(Buffer.byteLength(raw)>LIMIT)fail();
 const temp=path+"."+randomUUID()+".tmp";
 try{writeFileSync(temp,raw,{flag:"wx",mode:0o600});renameSync(temp,path);}finally{rmSync(temp,{force:true});}
}
export function protectedSession(session,hostId){
 const identity=session?.identity,tokens=session?.tokens,granted=typeof tokens?.scope==="string"?tokens.scope.split(/\s+/):[];
 if(!HOST.test(hostId)||session?.planScope!==true||!CLIENT.test(identity?.clientId||"")||!SUB.test(identity?.subjectHash||"")||!granted.includes("resource.invoke")||!granted.includes("chatgpt.tokens.use.direct")||String(tokens?.token_type).toLowerCase()!=="bearer"||!Number.isFinite(tokens?.expires_in)||tokens.expires_in<=0)fail();
 for(const key of ["access_token","refresh_token"])if(typeof tokens[key]!=="string"||!tokens[key]||tokens[key].length>24000||/[\x00-\x20\x7f]/.test(tokens[key]))fail();
 // Store only the fields needed for the same issued-client refresh.
 return {version:1,hostId,session:{identity:{clientId:identity.clientId,subjectHash:identity.subjectHash},planScope:true,tokens:{access_token:tokens.access_token,refresh_token:tokens.refresh_token,token_type:"Bearer",expires_in:tokens.expires_in,scope:tokens.scope}}};
}
export function importBundle(bundle,hostId){
 if(bundle?.version!==1||bundle.hostId!==hostId)fail();
 return protectedSession(bundle.session,hostId);
}
export function sshArgs(alias,operation){
 if(typeof alias!=="string"||! /^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}@)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(alias)||!["--init","--import"].includes(operation))fail();
 return ["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ConnectTimeout=10","--",alias,'cd "$HOME/Adminerva-Agency" && node scripts/agency-cloud-worker.mjs '+operation];
}
function ssh(alias,operation,input=""){
 const result=spawnSync("ssh",sshArgs(alias,operation),{input,encoding:"utf8",maxBuffer:LIMIT,timeout:30000,windowsHide:true});
 if(result.error||result.status!==0)throw Error("Private VM SSH transfer failed. Check the trusted host and checkout; do not share tokens.");
 return result.stdout.trim();
}
async function readBundle(){
 let size=0,parts=[];for await(const part of process.stdin){size+=part.length;if(size>LIMIT)fail();parts.push(part);}
 return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
async function transfer(label,alias){
 // Strict SSH host verification must already be configured by the owner.
 // Authorization URL is displayed only in this local interactive terminal.
 const hostId=ssh(alias,"--init");if(!HOST.test(hostId)||!LABEL.test(label))fail();
 const dir=metadataDirectory(),path=join(dir,"registration.json"),lock=join(dir,"registration.lock"),fd=openSync(lock,"wx",0o600);
 let session,moved=false;
 try{
   const metadata=readMetadata(path),registration=metadata?.accounts&&Object.hasOwn(metadata.accounts,label)?metadata.accounts[label]:null;
   if(!registration||!CLIENT.test(registration.clientId)||!SUB.test(registration.subjectHash))throw Error("Authorize the existing local account first.");
   const {attempt,callback}=await receiveAuthorization(hostId,registration);
   session=await exchange(attempt,callback);
   const bundle=protectedSession(session,hostId);
   if(ssh(alias,"--import",JSON.stringify(bundle))!=="IMPORTED")throw Error("VM import not acknowledged.");
   moved=true;console.log("Private VM authorization transferred over SSH. No inference request sent.");
 }finally{
   if(session&&!moved&&!await revoke(session.tokens,session.identity.clientId))console.error("Revocation not confirmed. Disconnect the app in ChatGPT Settings before retrying.");
   closeSync(fd);rmSync(lock,{force:true});
 }
}
// Standby polling does not contact the model provider. A new execution
// window and reviewed prompt are required in Headquarters before dispatch.
export async function runPrivateVmService({credential,session,refresh,call=callWorker,catalog=modelCatalog,run=executePairedReview,signal,sleep=ms=>new Promise(done=>setTimeout(done,ms)),log=console.log}){
 if(!CAP.test(credential))fail();
 let current=session,activeSessionId=null;
 const command=action=>call({action,credential,runtimeKind:"private_vm_service",...(action==="runner_disconnect"?{expectedSessionId:activeSessionId}:{})});
 try{
   while(!signal?.aborted){
     const reply=await command("runner_poll");
     activeSessionId=reply.sessionId||null;
     if(signal?.aborted)break;
     if(reply.state==="assignment"){
       if(!CAP.test(reply.credential||""))fail();
       // Refresh only when a task was actually granted. No automatic retry.
       current=await refresh(current);const models=await catalog(current);
       const receipt=await run(current,models,{credential:reply.credential,call,approve:async()=>true,signal});
       log("Private VM assignment receipt: "+receipt.outcome);
       if(receipt.outcome!=="completed")break;
     }else if(reply.state==="attention")break;
     else if(!["standby","idle","busy","paused"].includes(reply.state))throw Error("Unexpected VM state.");
     await sleep(reply.state==="standby"?45000:15000);
   }
 }finally{if(activeSessionId)try{await command("runner_disconnect");}catch{}}
}
async function vm(mode){
 const dir=privateDirectory(join(homedir(),".adminerva-agency-vm")),lock=join(dir,"runtime.lock"),fd=openSync(lock,"wx",0o600),hostPath=join(dir,"host.json"),tokenPath=join(dir,"session.json"),enrollPath=join(dir,"enrollment.json");
 try{
   let host=readPrivate(hostPath);
   if(!host){if(mode!=="--init")fail();host={hostId:"urn:uuid:"+randomUUID()};writePrivate(hostPath,host);}
   if(!HOST.test(host.hostId))fail();
   if(mode==="--init"){console.log(host.hostId);return;}
   if(mode==="--import"){
     if(readPrivate(tokenPath))throw Error("VM already has a session; sign out before replacing it.");
     const bundle=importBundle(await readBundle(),host.hostId);writePrivate(tokenPath,bundle);console.log("IMPORTED");return;
   }
   if(mode==="--enroll-service"){if(!readPrivate(tokenPath))throw Error("Complete provider authorization first.");const credential=await hiddenPrompt();if(!CAP.test(credential))fail();writePrivate(enrollPath,{credential});console.log("Private VM enrollment saved. Start the private user service.");return;}
   if(mode==="--clear-enrollment"){rmSync(enrollPath,{force:true});console.log("Local enrollment removed. Revoke enrollment in Headquarters as well.");return;}
   const stored=readPrivate(tokenPath);
   if(mode==="--signout"){
     rmSync(enrollPath,{force:true});if(!stored){console.log("No VM session saved.");return;}
     const {session}=importBundle(stored,host.hostId);
     const confirmed=await revoke(session.tokens,session.identity.clientId);rmSync(tokenPath,{force:true});
     console.log(confirmed?"VM session revoked and cleared.":"VM credentials cleared; remote revocation not confirmed. Disconnect the app in ChatGPT Settings.");return;
   }
   if(!stored)throw Error("No authorized VM session. Complete secure transfer first.");
   let current=importBundle(stored,host.hostId).session;
   const refresh=async session=>{
     const next=await refreshPlanSession(session);
     try{writePrivate(tokenPath,protectedSession(next,host.hostId));}catch{
       const confirmed=await revoke(next.tokens,next.identity.clientId);rmSync(tokenPath,{force:true});if(!confirmed)console.error("Remote revocation not confirmed; disconnect app in ChatGPT Settings.");throw Error("Could not persist rotated credentials; execution stopped.");
     }
     return next;
   };
   if(mode==="--service"){
     const enrollment=readPrivate(enrollPath);if(!CAP.test(enrollment?.credential||""))throw Error("Enroll private VM first.");
     const cancel=new AbortController(),stop=()=>cancel.abort();process.once("SIGINT",stop);process.once("SIGTERM",stop);
     try{await runPrivateVmService({credential:enrollment.credential,session:current,refresh,signal:cancel.signal});}finally{process.removeListener("SIGINT",stop);process.removeListener("SIGTERM",stop);}return;
   }
   // Renew once before model catalog; subsequent refreshes persist atomically.
   current=await refresh(current);const models=await modelCatalog(current);
   console.log("Private VM ready. Connect worker in Headquarters and paste its session credential here. Only approved read-only tasks and waves; no paid fallback. Session expires after at most eight hours.");
   const credential=await hiddenPrompt();if(!CAP.test(credential))fail();
   const cancel=new AbortController(),stop=()=>cancel.abort();process.once("SIGINT",stop);process.once("SIGTERM",stop);
   try{await runConnectedSession(current,models,{credential,refresh,runtimeKind:"private_vm",signal:cancel.signal,onSession:value=>{current=value;}});}
   finally{process.removeListener("SIGINT",stop);process.removeListener("SIGTERM",stop);}
   console.log("VM worker stopped. Plan credentials remain on the private VM until explicit sign-out. Check Headquarters before reconnecting.");
 }finally{closeSync(fd);rmSync(lock,{force:true});}
}
async function main(){
 const args=process.argv.slice(2),mode=args[0];
 if(mode==="--transfer"&&args.length===4&&args[3]==="--confirm-plan-only")return transfer(args[1],args[2]);
 if(["--init","--import","--signout","--enroll-service","--clear-enrollment"].includes(mode)&&args.length===1)return vm(mode);
 if(["--run","--service"].includes(mode)&&args.length===2&&args[1]==="--confirm-plan-only")return vm(mode);
 throw Error("Use the private VM authorization runbook.");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error("Private VM operation stopped. No automatic retry. Check the private VM runbook and Headquarters; never share credentials.");process.exitCode=1;});
