#!/usr/bin/env node
// Local, owner-operated SIWC authorization/catalog probe and explicit synthetic inference pilot.
// No API key, provider token import, source upload or app-server launch.
// OAuth tokens exist only in process memory; attempt revocation before exit.
import {createHash,randomBytes,randomUUID,createPublicKey,verify} from "node:crypto";
import {createServer} from "node:http";
import {mkdirSync,readFileSync,writeFileSync,renameSync,rmSync,lstatSync,openSync,closeSync} from "node:fs";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {callWorker,hiddenPrompt} from "./agency-worker.mjs";
import {runReadOnlyPilot,runReadOnlyReview,PILOT_MODEL} from "./agency-inference.mjs";
const ISSUER="https://auth.openai.com",RESOURCE="https://api.openai.com/v1";
const APP_NAME="Adminerva Agency Worker";
const SCOPES="openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const CLIENT=/^oaiapp_[a-zA-Z0-9_-]{1,160}$/;
const HOST=/^urn:uuid:[a-f0-9-]{36}$/;
const LABEL=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
const hash=v=>createHash("sha256").update(v).digest("base64url");
const rand=()=>randomBytes(32).toString("base64url");
const fail=()=>{throw Error("Authorization or provider metadata check failed.");};
function safeEqual(a,b){return typeof a==="string"&&typeof b==="string"&&a===b;}
export function makeAttempt({hostId,registration=null,port}){
 if(!HOST.test(hostId)||!Number.isInteger(port)||port<1||port>65535||registration&&!CLIENT.test(registration.clientId))fail();
 const verifier=rand(),state=rand(),nonce=rand(),redirectUri="http://127.0.0.1:"+port+"/auth/callback";
 const url=new URL(ISSUER+"/api/accounts/authorize");
 const params={client_id:registration?.clientId||"dynamic_agent_client",ext_agent_host_id:hostId,response_type:"code",redirect_uri:redirectUri,scope:SCOPES,resource:RESOURCE,state,nonce,code_challenge_method:"S256",code_challenge:hash(verifier)};
 if(!registration)params.agent_name_hint=APP_NAME;
 for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
 return {url:url.href,redirectUri,verifier,state,nonce,registration};
}
export function parseCallback(raw,attempt){
 const url=new URL(raw,attempt.redirectUri);
 if(url.origin!==new URL(attempt.redirectUri).origin||url.pathname!=="/auth/callback"||url.searchParams.getAll("state").length!==1||!safeEqual(url.searchParams.get("state"),attempt.state))fail();
 if(url.searchParams.has("error"))throw Error("Authorization denied or unavailable.");
 if(url.searchParams.getAll("code").length!==1||url.searchParams.getAll("client_id").length>1)fail();
 const code=url.searchParams.get("code"),returned=url.searchParams.get("client_id"),clientId=attempt.registration?.clientId||returned;
 if(!CLIENT.test(clientId||"")||!code||code.length>4096||returned&&returned!==clientId)fail();
 return {code,clientId};
}
export function verifyIdentity(token,{keys,clientId,nonce,registration=null,now=Date.now()}){
 if(typeof token!=="string"||token.length>24000)fail();
 const parts=token.split(".");if(parts.length!==3||parts.some(p=>!/^[a-zA-Z0-9_-]+$/.test(p)))fail();
 const header=JSON.parse(Buffer.from(parts[0],"base64url")),claims=JSON.parse(Buffer.from(parts[1],"base64url"));
 // Restrict algorithms to asymmetric public signing keys. No token-supplied URLs.
 const allowed={RS256:{kty:"RSA",algorithm:"RSA-SHA256"},ES256:{kty:"EC",algorithm:"sha256"}};
 const spec=Object.hasOwn(allowed,header.alg)?allowed[header.alg]:null;
 if(!spec||typeof header.kid!=="string"||header.crit||!Array.isArray(keys))fail();
 const candidates=keys.filter(k=>k&&typeof k==="object"&&k.kid===header.kid&&k.kty===spec.kty&&(!k.alg||k.alg===header.alg)&&(!k.use||k.use==="sig"));
 if(candidates.length!==1||header.alg==="ES256"&&candidates[0].crv!=="P-256")fail();
 const key=createPublicKey({key:candidates[0],format:"jwk"});
 if(!verify(spec.algorithm,Buffer.from(parts[0]+"."+parts[1]),header.alg==="ES256"?{key,dsaEncoding:"ieee-p1363"}:key,Buffer.from(parts[2],"base64url")))fail();
 const sec=Math.floor(now/1000),aud=Array.isArray(claims.aud)?claims.aud:[claims.aud];
 if(claims.iss!==ISSUER||!aud.includes(clientId)||((aud.length>1||claims.azp!==undefined)&&claims.azp!==clientId)||!Number.isSafeInteger(claims.exp)||claims.exp<=sec||!Number.isSafeInteger(claims.iat)||claims.iat>sec+60||claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>sec+60)||!safeEqual(claims.nonce,nonce)||typeof claims.sub!=="string"||!claims.sub||claims.sub.length>256)fail();
 const subjectHash=hash(claims.iss+"\n"+claims.sub);
 if(registration&&registration.subjectHash!==subjectHash)fail();
 return {clientId,subjectHash};
}
async function jsonRequest(url,opts={},fetchImpl=fetch){
 const res=await fetchImpl(url,{...opts,redirect:"error",signal:AbortSignal.timeout(15000)});
 if(!res.ok)fail();
 // Bounded metadata response, never log raw provider errors or tokens.
 const data=await res.text();if(data.length>1024*1024)fail();return JSON.parse(data);
}
export async function exchange(attempt,callback,{fetchImpl=fetch,now=Date.now()}={}){
 const {code,clientId}=callback;
 if(!CLIENT.test(clientId||"")||attempt.registration&&attempt.registration.clientId!==clientId||typeof code!=="string"||!code||code.length>4096)fail();
 const body=new URLSearchParams({grant_type:"authorization_code",client_id:clientId,code,code_verifier:attempt.verifier,redirect_uri:attempt.redirectUri,resource:RESOURCE});
 const tokens=await jsonRequest(ISSUER+"/api/accounts/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body},fetchImpl);
 try{
   const jwks=await jsonRequest(ISSUER+"/.well-known/jwks.json",{},fetchImpl);
   const identity=verifyIdentity(tokens.id_token,{keys:jwks.keys,clientId,nonce:attempt.nonce,registration:attempt.registration,now});
   const granted=typeof tokens.scope==="string"?tokens.scope.split(/\s+/):[];
   const planScope=granted.includes("chatgpt.tokens.use.direct")&&granted.includes("resource.invoke");
   if(planScope&&(typeof tokens.access_token!=="string"||!tokens.access_token||String(tokens.token_type).toLowerCase()!=="bearer"||!Number.isFinite(tokens.expires_in)||tokens.expires_in<=0))fail();
   return {identity,planScope,tokens};
 }catch(e){await revoke(tokens,clientId,fetchImpl);throw e;}
}
export async function refreshPlanSession(session,{fetchImpl=fetch}={}){
 if(!session?.planScope||!CLIENT.test(session.identity?.clientId||"")||typeof session.tokens?.refresh_token!=="string"||!session.tokens.refresh_token)fail();
 const body=new URLSearchParams({grant_type:"refresh_token",client_id:session.identity.clientId,refresh_token:session.tokens.refresh_token,resource:RESOURCE});
 const tokens=await jsonRequest(ISSUER+"/api/accounts/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body},fetchImpl);
 // A rotated token is the only renewable token after this response.
 const granted=typeof tokens.scope==="string"?tokens.scope.split(/\s+/):[];
 if(!granted.includes("resource.invoke")||!granted.includes("chatgpt.tokens.use.direct")||typeof tokens.access_token!=="string"||!tokens.access_token||typeof tokens.refresh_token!=="string"||!tokens.refresh_token||String(tokens.token_type).toLowerCase()!=="bearer"||!Number.isFinite(tokens.expires_in)||tokens.expires_in<=0){await revoke(tokens,session.identity.clientId,fetchImpl);fail();}
 return {...session,tokens};
}
export async function modelCatalog(session,{fetchImpl=fetch}={}){
 if(!session.planScope)throw Error("ChatGPT plan permission was not granted.");
 const data=await jsonRequest(RESOURCE+"/models",{headers:{Authorization:"Bearer "+session.tokens.access_token}},fetchImpl);
 if(!Array.isArray(data.models))fail();
 return data.models.filter(m=>m?.visibility==="list"&&typeof m.slug==="string"&&/^[a-zA-Z0-9_.-]{1,160}$/.test(m.slug)&&typeof m.display_name==="string"&&m.display_name.length<=160).map(m=>({slug:m.slug,displayName:m.display_name})).slice(0,100);
}
export async function revoke(tokens,clientId,fetchImpl=fetch){
 if(!tokens?.refresh_token)return false;
 try{
   const meta=await jsonRequest(ISSUER+"/.well-known/openid-configuration",{},fetchImpl),url=new URL(meta.revocation_endpoint);
   if(url.origin!==ISSUER||url.username||url.password||url.hash||url.search)fail();
   const body=new URLSearchParams({token:tokens.refresh_token,token_type_hint:"refresh_token",client_id:clientId});
   const res=await fetchImpl(url.href,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body,redirect:"error",signal:AbortSignal.timeout(10000)});
   return res.status===200;
 }catch{return false;}
}
// Future app-server configuration only. Never spawn a model process here.
export function codexPlanArgs(){
 const provider="model_providers.openai_chatgpt_plan.";
 return ["app-server","--listen","stdio://","-c",'model_provider="openai_chatgpt_plan"',...Object.entries({name:'"ChatGPT plan"',base_url:'"https://api.openai.com/v1"',env_key:'"ACCESS_TOKEN"',wire_api:'"responses"',requires_openai_auth:"false",supports_websockets:"false"}).flatMap(([k,v])=>["-c",provider+k+"="+v])];
}
export function metadataDirectory(){
 const dir=join(homedir(),".adminerva-agency");mkdirSync(dir,{recursive:true,mode:0o700});
 const stat=lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||process.platform!=="win32"&&(stat.mode&0o077)!==0)throw Error("Local registration directory must be private.");
 return dir;
}
export function readMetadata(path){
 try{const stat=lstatSync(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536||process.platform!=="win32"&&(stat.mode&0o077)!==0)fail();return JSON.parse(readFileSync(path,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}
}
export function writeMetadata(path,data){
 const temp=path+"."+randomUUID()+".tmp";
 try{writeFileSync(temp,JSON.stringify(data),{flag:"wx",mode:0o600});renameSync(temp,path);}finally{rmSync(temp,{force:true});}
}
export async function receiveAuthorization(hostId,registration){
 let attempt;
 const server=createServer();server.requestTimeout=10000;server.headersTimeout=10000;
 await new Promise((done,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",done);});
 attempt=makeAttempt({hostId,registration,port:server.address().port});
 try{
   return await new Promise((done,reject)=>{
     const timer=setTimeout(()=>reject(Error("Authorization timed out.")),180000);
     server.on("request",(req,res)=>{
       const headers={"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'"};
       if(req.method!=="GET"||req.headers.host!==new URL(attempt.redirectUri).host){res.writeHead(400,headers);res.end("Invalid request.");return;}
       try{
         const raw=new URL(req.url,attempt.redirectUri);
         if(raw.pathname!=="/auth/callback"||raw.searchParams.get("state")!==attempt.state){res.writeHead(400,headers);res.end("Invalid callback.");return;}
         const callback=parseCallback(req.url,attempt);clearTimeout(timer);res.writeHead(200,headers);res.end("Authorization received. Return to the terminal.");done({attempt,callback});
       }catch{clearTimeout(timer);res.writeHead(400,headers);res.end("Authorization did not complete. Return to the terminal.");reject(Error("Authorization did not complete."));}
     });
     console.log("Continue with ChatGPT: open this OpenAI authorization URL in your system browser. Do not share it.\n"+attempt.url);
   });
 }finally{server.closeAllConnections();await new Promise(done=>server.close(done));}
}
// Deliberately separate from ordinary preflight. OAuth is completed before
// claiming a short-lived task grant; no provider request until exact prompt
// preview, local consent and server start authorization.
async function confirmPrompt(prompt,deadline){
 if(!process.stdin.isTTY||!process.stdin.setRawMode)return false;
 console.log("\nEXACT prompt to OpenAI (no tools/files):\n"+prompt+"\nType YES and press Enter to submit exactly one request; anything else cancels.");
 return new Promise(done=>{
   let text="",finished=false;
   const end=value=>{if(finished)return;finished=true;clearTimeout(timer);process.stdin.removeListener("data",read);process.stdin.setRawMode(false);process.stdin.pause();process.stderr.write("\n");done(value);};
   const read=buffer=>{for(const ch of buffer.toString("utf8")){if(ch==="\u0003")return end(false);if(ch==="\r"||ch==="\n")return end(text==="YES");if(ch==="\b"||ch==="\u007f")text=text.slice(0,-1);else if(text.length<20)text+=ch;}};
   const timer=setTimeout(()=>end(false),Math.max(1,Math.min(45000,deadline-Date.now()-120000)));
   process.stdin.setRawMode(true);process.stdin.on("data",read);process.stdin.resume();
 });
}
export async function executePairedReview(session,models,{credential,call=callWorker,approve=confirmPrompt,run=runReadOnlyReview,signal,now=Date.now}={}){
 if(!session?.planScope||!models.some(m=>m.slug===PILOT_MODEL))throw Error("Plan permission or review model unavailable. No task claimed.");
 const claim=await call({action:"claim",credential,expectedKind:"plan_review"});
 if(claim.state!=="claimed"||claim.kind!=="plan_review"||claim.model!==PILOT_MODEL||claim.additionalAiBudgetPhp!==0||typeof claim.prompt!=="string"||claim.prompt.length>12000||createHash("sha256").update(claim.prompt,"utf8").digest("hex")!==claim.promptHash||!Number.isSafeInteger(claim.runDeadline))throw Error("Unexpected review grant; no inference started. Refresh Headquarters.");
 const start=now(),receipt={outcome:"declined",promptHash:claim.promptHash,model:PILOT_MODEL,responseId:null,summary:null,inputTokens:null,outputTokens:null,totalTokens:null,elapsedMs:0};
 const allowed=["quota_or_rate_limit","authorization","billing_blocked","provider_unavailable","provider_failed","unsupported_capability","cancelled","timeout","connection_or_protocol_failure","model_unavailable","output_limit","invalid_stream","incomplete","unexpected_tool","stream_limit"];
 if(await approve(claim.prompt,claim.runDeadline)&&!signal?.aborted){
   receipt.outcome="start_not_confirmed";
   try{
     const started=await call({action:"start_review",credential,promptHash:claim.promptHash});
     if(started.started!==true)throw Error("Start authorization unavailable.");
     try{
       const report=phase=>{if(["request_initiated","response_open","output_received"].includes(phase))void Promise.resolve().then(()=>call({action:"review_progress",credential,promptHash:claim.promptHash,phase})).catch(()=>{});};
       const result=await run(session,models,claim.prompt,{confirm:true,signal,onProgress:report});
       if(result.text.length>6000)receipt.outcome="output_limit";
       else Object.assign(receipt,{outcome:"completed",responseId:result.responseId,summary:result.text,...result.usage});
     }catch(e){receipt.outcome=allowed.includes(e.code)?e.code:"connection_or_protocol_failure";}
   }catch{}
 }
 receipt.elapsedMs=Math.min(180000,Math.max(0,Math.round(now()-start)));
 // Only receipt acknowledgment can be retried, never the model request.
 let ack;try{ack=await call({action:"complete",credential,receipt});}catch{ack=await call({action:"complete",credential,receipt});}
 if(ack.state!=="completed")throw Error("Receipt not acknowledged. Refresh Headquarters; do not rerun inference.");
 return receipt;
}
export async function runConnectedSession(session,models,{credential,call=callWorker,run=executePairedReview,refresh=refreshPlanSession,signal,runtimeKind="local",sleep=ms=>new Promise(done=>setTimeout(done,ms)),now=Date.now,onSession=()=>{},log=console.log}={}){
 if(!["local","private_vm"].includes(runtimeKind))fail();
 let current=session,expires=now()+Math.min(session.tokens.expires_in*1000,3600000),end=now()+8*3600000;
 try{
   while(!signal?.aborted&&now()<end){
     if(expires-now()<150000){
       current=await refresh(current);onSession(current);expires=now()+Math.min(current.tokens.expires_in*1000,3600000);
       if(expires-now()<150000)throw Error("Renewed session too short.");
     }
     const reply=await call({action:"runner_poll",credential,runtimeKind});
     if(Number.isSafeInteger(reply.expiresAt))end=Math.min(end,reply.expiresAt);
     if(reply.state==="assignment"){
       if(!/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/i.test(reply.credential||"")||signal?.aborted)break;
       const receipt=await run(current,models,{credential:reply.credential,call,approve:async()=>true,signal});
       log("Assignment receipt: "+receipt.outcome+". Review in Headquarters.");
       if(receipt.outcome!=="completed")break;
     }else if(!["idle","busy","paused"].includes(reply.state))break;
     await sleep(15000);
   }
 }finally{try{await call({action:"runner_disconnect",credential,runtimeKind});}catch{}}
 return current;
}
async function main(){
 const args=process.argv.slice(2);
 const pilot=args[0]==="--pilot",taskMode=args[0]==="--task",sessionMode=args[0]==="--session",inference=pilot||taskMode||sessionMode;
 if(!["--authorize","--pilot","--task","--session"].includes(args[0])||!LABEL.test(args[1]||"")||(!inference&&args.length!==2)||(inference&&(args.length!==3||args[2]!=="--confirm-plan-only")))throw Error("Usage: node scripts/agency-chatgpt.mjs --authorize owner OR --pilot owner --confirm-plan-only");
 const label=args[1],dir=metadataDirectory(),path=join(dir,"registration.json"),lock=join(dir,"registration.lock");
 const fd=openSync(lock,"wx",0o600);let session;
 try{
   const metadata=readMetadata(path)||{hostId:"urn:uuid:"+randomUUID(),accounts:{}};
   if(!HOST.test(metadata.hostId)||!metadata.accounts||typeof metadata.accounts!=="object"||Array.isArray(metadata.accounts))fail();
   const registration=Object.hasOwn(metadata.accounts,label)?metadata.accounts[label]:null;
   if(registration&&(!CLIENT.test(registration.clientId)||! /^[a-zA-Z0-9_-]{43}$/.test(registration.subjectHash)))fail();
   writeMetadata(path,metadata);
   if(inference&&!registration)throw Error("Complete the authorization probe before running the pilot.");
   console.log("Local registration: "+label+(inference?". One supervised model request; no tools or paid fallback. Proceed only with credits and automatic reload disabled.":". Authorization and model catalog only; no AI inference or paid fallback."));
   const {attempt,callback}=await receiveAuthorization(metadata.hostId,registration);
   session=await exchange(attempt,callback);
   metadata.accounts={...metadata.accounts,[label]:session.identity};writeMetadata(path,metadata);
   if(!session.planScope){console.log("Identity validated, but ChatGPT plan permission was not granted.");return;}
   const models=await modelCatalog(session);console.log("ChatGPT plan permission granted. Visible models: "+models.length+". Catalog is not proof of inference entitlement or free remaining capacity.");
   for(const m of models)console.log(m.slug+" — "+m.displayName.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,""));
   if(!inference){console.log("No inference request was sent. Check ChatGPT Settings → Usage for app limits before any future model run.");return;}
   if(sessionMode){
     console.log("Connect worker in Headquarters; paste the session credential once. This session accepts only browser-approved read-only tasks and mission waves, sequentially, for up to eight hours. Keep the computer awake. Ctrl+C disconnects. No paid fallback.");
     const credential=await hiddenPrompt();if(!/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/i.test(credential))throw Error("Invalid session credential.");
     const cancel=new AbortController(),interrupt=()=>cancel.abort();process.once("SIGINT",interrupt);
     try{await runConnectedSession(session,models,{credential,signal:cancel.signal,onSession:value=>{session=value;}});}
     finally{process.removeListener("SIGINT",interrupt);}return;
   }
   if(taskMode){
     console.log("Pair the task in Headquarters now, then paste its one-time credential.");const credential=await hiddenPrompt();
     if(!/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/i.test(credential))throw Error("Invalid worker credential.");
     const cancel=new AbortController(),interrupt=()=>cancel.abort();process.once("SIGINT",interrupt);
     try{const result=await executePairedReview(session,models,{credential,signal:cancel.signal});console.log("Task review receipt: "+result.outcome+". Refresh Headquarters. Do not repeat a completed request.");if(result.outcome!=="completed")process.exitCode=1;}
     finally{process.removeListener("SIGINT",interrupt);}return;
   }
   console.log("Running one read-only synthetic review with "+PILOT_MODEL+". No repository or school data sent.");
   const cancel=new AbortController(),onInterrupt=()=>cancel.abort();process.once("SIGINT",onInterrupt);
   try{
     const result=await runReadOnlyPilot(session,models,{confirm:true,signal:cancel.signal});
     console.log("Pilot completed. Model: "+result.model+"\n"+result.text+"\nReported usage: "+JSON.stringify(result.usage));
     console.log("One completed inference. Verify credit usage in ChatGPT Settings. This is not an Agency task or a Codex app-server run.");
   }catch(e){console.error("Pilot stopped: "+(e.code||"unknown")+". No automatic retry or fallback. Check Usage before attempting again.");if(e.diagnostics)console.error("Safe diagnostics: "+JSON.stringify(e.diagnostics));process.exitCode=1;}
   finally{process.removeListener("SIGINT",onInterrupt);}
 }finally{
   if(session&&!await revoke(session.tokens,session.identity.clientId))console.error("Remote session revocation was not confirmed. Disconnect the app in ChatGPT Settings if needed. No tokens were saved locally.");
   closeSync(fd);rmSync(lock,{force:true});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error("Authorization or pilot did not finish. No automatic retry was made. Check Usage and the local registration before retrying.");process.exitCode=1;});
