import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,createHash} from "node:crypto";
import {mkdtempSync,rmSync,chmodSync,symlinkSync,lstatSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateDirectory,readPrivate,writePrivate,protectedSession,importBundle,sshArgs,runPrivateVmService} from "../scripts/agency-cloud-worker.mjs";
import {runReadOnlyPilot,runReadOnlyReview,PILOT_MODEL,PILOT_PROMPT} from "../scripts/agency-inference.mjs";
import {runConnectedSession,refreshPlanSession,executePairedReview,makeAttempt,parseCallback,verifyIdentity,exchange,modelCatalog,revoke,codexPlanArgs} from "../scripts/agency-chatgpt.mjs";
const hostId="urn:uuid:12345678-1234-4234-8234-123456789abc",clientId="oaiapp_fixture",now=1700000000000;
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const jwk={...publicKey.export({format:"jwk"}),kid:"fixture",alg:"RS256",use:"sig"};
function jwt(attempt,changes={}){
 const enc=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
 const payload={iss:"https://auth.openai.com",aud:clientId,sub:"account-fixture",exp:now/1000+120,iat:now/1000,nonce:attempt.nonce,...changes};
 const text=enc({alg:"RS256",kid:"fixture"})+"."+enc(payload);
 return text+"."+sign("RSA-SHA256",Buffer.from(text),privateKey).toString("base64url");
}
const ok=x=>({ok:true,status:200,text:async()=>JSON.stringify(x)});
test("fresh state/nonce/PKCE and exact callback/issued-client binding",()=>{
 const a=makeAttempt({hostId,port:1455}),b=makeAttempt({hostId,port:1455}),url=new URL(a.url);
 assert.notEqual(a.state,b.state);assert.notEqual(a.nonce,b.nonce);
 assert.equal(url.searchParams.get("code_challenge"),createHash("sha256").update(a.verifier).digest("base64url"));
 assert.equal(url.searchParams.get("client_id"),"dynamic_agent_client");
 assert.equal(parseCallback("/auth/callback?code=abc&state="+a.state+"&client_id="+clientId,a).clientId,clientId);
 for(const path of ["/auth/callback?code=abc&state=wrong&client_id="+clientId,"/auth/callback?code=abc&state="+a.state,"/auth/callback?error=access_denied&state="+a.state])assert.throws(()=>parseCallback(path,a));
 const registration={clientId,subjectHash:"x"};const returning=makeAttempt({hostId,port:1456,registration});assert.equal(new URL(returning.url).searchParams.get("client_id"),clientId);
 assert.throws(()=>parseCallback("/auth/callback?code=abc&state="+returning.state+"&client_id=oaiapp_other",returning));
});
test("identity signature, audience, nonce, expiry and returning account are enforced",()=>{
 const a=makeAttempt({hostId,port:1455}),opts={keys:[jwk],clientId,nonce:a.nonce,now};
 const identity=verifyIdentity(jwt(a),opts);assert.equal(identity.clientId,clientId);
 for(const changes of [{aud:"other"},{nonce:"other"},{exp:now/1000-1},{iss:"https://evil.test"},{sub:"other"}]){
  assert.throws(()=>verifyIdentity(jwt(a,changes),{...opts,registration:identity}));
 }
 const token=jwt(a);const parts=token.split(".");parts[2]=(parts[2][0]==="a"?"b":"a")+parts[2].slice(1);assert.throws(()=>verifyIdentity(parts.join("."),opts));
});
test("exchange and catalog are fixed endpoints, plan permission required, no inference and revocation constrained",async()=>{
 const a=makeAttempt({hostId,port:1455}),calls=[];
 const fetchImpl=async(url,opts)=>{
  calls.push(url);assert.equal(opts.redirect,"error");
  if(url.endsWith("/oauth/token")){assert.equal(opts.body.get("client_id"),clientId);assert.equal(opts.body.get("redirect_uri"),a.redirectUri);return ok({id_token:jwt(a),access_token:"fixture-access",refresh_token:"fixture-refresh",token_type:"Bearer",expires_in:3600,scope:"openid resource.invoke chatgpt.tokens.use.direct"});}
  if(url.endsWith("/jwks.json"))return ok({keys:[jwk]});
  if(url==="https://api.openai.com/v1/models"){assert.equal(opts.headers.Authorization,"Bearer fixture-access");return ok({models:[{slug:"fixture",display_name:"Fixture",visibility:"list"},{slug:"hidden",display_name:"Hidden",visibility:"hidden"}]});}
  if(url.endsWith("openid-configuration"))return ok({revocation_endpoint:"https://auth.openai.com/api/accounts/oauth/revoke"});
  if(url.endsWith("/revoke")){assert.equal(opts.body.get("token"),"fixture-refresh");return {status:200};}
  throw Error("Unexpected network call");
 };
 const session=await exchange(a,{clientId,code:"fixture"},{fetchImpl,now});
 assert.equal(session.planScope,true);assert.deepEqual(await modelCatalog(session,{fetchImpl}),[{slug:"fixture",displayName:"Fixture"}]);
 assert.equal(await revoke(session.tokens,clientId,fetchImpl),true);
 await assert.rejects(modelCatalog({...session,planScope:false},{fetchImpl}));
 assert.equal(await revoke(session.tokens,clientId,async()=>ok({revocation_endpoint:"https://evil.test/revoke"})),false);
 assert.ok(!calls.some(x=>x.endsWith("/responses")));
 assert.ok(codexPlanArgs().includes('model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"'));
 assert.ok(codexPlanArgs().every(x=>!x.includes("fixture-access")));
});

test("valid identity with omitted plan permission cannot access model catalog",async()=>{
 const a=makeAttempt({hostId,port:1455});
 let calls=0;const fetchImpl=async(url)=>{
  calls++;
  if(url.endsWith("/oauth/token"))return ok({id_token:jwt(a),access_token:"identity-only",token_type:"Bearer",expires_in:3600,scope:"openid profile email"});
  if(url.endsWith("/jwks.json"))return ok({keys:[jwk]});
  throw Error("Unexpected provider call");
 };
 const session=await exchange(a,{clientId,code:"fixture"},{fetchImpl,now});
 assert.equal(session.planScope,false);
 await assert.rejects(modelCatalog(session,{fetchImpl}));assert.equal(calls,2);
});

const session={planScope:true,tokens:{access_token:"fixture-access"}},catalog=[{slug:PILOT_MODEL}];
const completed={type:"response.completed",response:{id:"resp_fixture",status:"completed",usage:{input_tokens:42,output_tokens:18,total_tokens:60}}};
const delta={type:"response.output_text.delta",delta:"Empty input yields NaN."};
const sse=(events,split=true)=>{
 const payload=events.map(e=>"data: "+JSON.stringify(e)+"\r\n\r\n").join("");
 return new Response(new ReadableStream({start(c){const buf=new TextEncoder().encode(payload);if(split){c.enqueue(buf.slice(0,19));c.enqueue(buf.slice(19));}else c.enqueue(buf);c.close();}}),{headers:{"content-type":"text/event-stream"}});
};
test("pilot sends exactly one fixed plan-authenticated request with no tools and requires completed stream",async()=>{
 let calls=0;
 const fetchImpl=async(url,opts)=>{
  calls++;assert.equal(url,"https://api.openai.com/v1/responses");assert.equal(opts.headers.Authorization,"Bearer fixture-access");assert.equal(opts.redirect,"error");
  assert.deepEqual(JSON.parse(opts.body),{model:PILOT_MODEL,input:[{role:"user",content:PILOT_PROMPT}],store:false,stream:true});
  return sse([delta,completed]);
 };
 const result=await runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl});assert.equal(calls,1);assert.equal(result.outcome,"completed");assert.equal(result.text,delta.delta);assert.equal(result.usage.totalTokens,60);
});
test("pilot fails closed for quota, missing confirmation/model, incomplete stream, failed or unexpected tool; no retry",async()=>{
 let calls=0;const fetchImpl=async()=>{calls++;return new Response("",{status:429});};
 await assert.rejects(runReadOnlyPilot(session,catalog,{fetchImpl}),{code:"operator_confirmation_required"});
 await assert.rejects(runReadOnlyPilot(session,[],{confirm:true,fetchImpl}),{code:"model_unavailable"});
 await assert.rejects(runReadOnlyPilot({...session,planScope:false},catalog,{confirm:true,fetchImpl}),{code:"authorization"});assert.equal(calls,0);
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl}),{code:"quota_or_rate_limit"});assert.equal(calls,1);
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([delta])}),{code:"incomplete"});
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([delta,{type:"response.failed",response:{error:{code:"usage_limit_reached"}}}])}),{code:"quota_or_rate_limit"});
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([{type:"response.output_item.added",item:{type:"function_call"}}])}),{code:"unexpected_tool"});
});

test("plan preview errors preserve only allowlisted metadata, even on HTTP 200 admission JSON",async()=>{
 for(const status of [400,200]){
  await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>new Response(JSON.stringify({error:{code:"subscription_sharing_unsupported_capability",param:"max_output_tokens",message:"secret-raw-message"}}),{status,headers:{"content-type":"application/json","x-request-id":"req_fixture"}})}),e=>{
   assert.equal(e.code,"unsupported_capability");assert.equal(e.diagnostics.httpStatus,status);assert.equal(e.diagnostics.param,"max_output_tokens");assert.equal(e.diagnostics.requestId,"req_fixture");assert.ok(!JSON.stringify(e.diagnostics).includes("secret-raw-message"));return true;
  });
 }
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([{type:"response.failed",response:{error:{code:"subscription_sharing_usage_limit_exceeded"}}}])}),{code:"quota_or_rate_limit"});
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([{type:"response.failed",response:{error:{code:"subscription_sharing_usage_unavailable"}}}])}),{code:"provider_unavailable"});
});
test("SSE completion tolerates trailing metadata; wrong format fails with safe stage and no body dump",async()=>{
 const result=await runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>sse([delta,completed,{type:"response.usage",usage:{}}])});
 assert.equal(result.outcome,"completed");
 await assert.rejects(runReadOnlyPilot(session,catalog,{confirm:true,fetchImpl:async()=>new Response("secret-html",{headers:{"content-type":"text/html"}})}),e=>e.code==="invalid_stream"&&e.diagnostics.contentType==="text/html"&&!JSON.stringify(e.diagnostics).includes("secret-html"));
});

test("task review submits the exact previewed prompt once, never retries provider, and retries only receipt",async()=>{
 const prompt="Public context only.",promptHash=createHash("sha256").update(prompt).digest("hex");
 let starts=0,runs=0,receipts=0;
 const call=async input=>{
  if(input.action==="claim"){assert.equal(input.expectedKind,"plan_review");return {state:"claimed",kind:"plan_review",model:PILOT_MODEL,additionalAiBudgetPhp:0,prompt,promptHash,runDeadline:Date.now()+180000};}
  if(input.action==="start_review"){starts++;assert.equal(input.promptHash,promptHash);return {started:true};}
  receipts++;assert.equal(input.receipt.summary,"Proposal only");if(receipts===1)throw Error("Lost ack");return {state:"completed"};
 };
 const result=await executePairedReview(session,catalog,{credential:"fixture",call,approve:async p=>{assert.equal(p,prompt);return true;},run:async(s,m,p,o)=>{runs++;assert.equal(p,prompt);assert.equal(o.confirm,true);return {text:"Proposal only",responseId:"resp_fixture",usage:{inputTokens:2,outputTokens:3,totalTokens:5}};}});
 assert.equal(result.outcome,"completed");assert.deepEqual([starts,runs,receipts],[1,1,2]);
});
test("task review decline or rejected start cannot invoke inference",async()=>{
 const prompt="Public context",promptHash=createHash("sha256").update(prompt).digest("hex");
 for(const consent of [false,true]){
  const result=await executePairedReview(session,catalog,{credential:"fixture",approve:async()=>consent,call:async x=>{
   if(x.action==="claim")return {state:"claimed",kind:"plan_review",model:PILOT_MODEL,additionalAiBudgetPhp:0,prompt,promptHash,runDeadline:Date.now()+180000};
   if(x.action==="start_review")throw Error("Paused");
   assert.equal(x.receipt.outcome,consent?"start_not_confirmed":"declined");return {state:"completed"};
  },run:async()=>assert.fail("No inference permitted")});
  assert.equal(result.outcome,consent?"start_not_confirmed":"declined");
 }
});

test("connected session refresh rotates only local tokens and sends no provider token to Firebase",async()=>{
 const session={planScope:true,identity:{clientId:"oaiapp_fixture"},tokens:{access_token:"old",refresh_token:"refresh-old",expires_in:3600}};
 const next=await refreshPlanSession(session,{fetchImpl:async(url,options)=>{
  assert.equal(url,"https://auth.openai.com/api/accounts/oauth/token");assert.equal(options.body.get("grant_type"),"refresh_token");assert.equal(options.body.get("refresh_token"),"refresh-old");assert.equal(options.body.get("client_id"),"oaiapp_fixture");assert.equal(options.body.has("scope"),false);
  return ok({access_token:"new",refresh_token:"refresh-new",expires_in:3600,token_type:"Bearer",scope:"resource.invoke chatgpt.tokens.use.direct"});
 }});
 assert.equal(next.tokens.refresh_token,"refresh-new");assert.equal(next.identity,session.identity);
 const credential="a1234567-1234-4123-8123-123456789abc.b1234567-1234-4123-8123-123456789abc."+"a".repeat(43),controller=new AbortController();let runs=0,disconnects=0,polls=0;
 await runConnectedSession(next,[{slug:PILOT_MODEL}],{credential:"session-fixture",signal:controller.signal,sleep:async()=>{},log:()=>{},call:async x=>{
  assert.ok(!JSON.stringify(x).includes("refresh-new"));if(x.action==="runner_disconnect"){disconnects++;return {state:"stopped"};}polls++;return {state:"assignment",credential};
 },run:async(s,m,o)=>{assert.equal(s.tokens.access_token,"new");assert.equal(await o.approve(),true);runs++;controller.abort();return {outcome:"completed"};}});
 assert.deepEqual([runs,polls,disconnects],[1,1,1]);
});

test("provider progress reports only bounded phases, never raw generated text",async()=>{
 const phases=[];
 await runReadOnlyReview(session,catalog,PILOT_PROMPT,{confirm:true,onProgress:phase=>phases.push(phase),fetchImpl:async()=>sse([delta,delta,completed])});
 assert.deepEqual(phases,["request_initiated","response_open","output_received"]);
});

test("private VM transfer is host bound, minimal and rejects insecure SSH arguments",()=>{
 const session={identity:{clientId,subjectHash:"a".repeat(43)},planScope:true,tokens:{access_token:"fixture-access",refresh_token:"fixture-refresh",token_type:"Bearer",scope:"resource.invoke chatgpt.tokens.use.direct",expires_in:3600,id_token:"not-retained"}};
 const bundle=protectedSession(session,hostId);
 assert.equal(bundle.session.tokens.refresh_token,"fixture-refresh");assert.equal(bundle.session.tokens.id_token,undefined);
 assert.deepEqual(importBundle(bundle,hostId),bundle);
 assert.throws(()=>importBundle(bundle,"urn:uuid:abcdef12-1234-4234-8234-123456789abc"));
 assert.throws(()=>protectedSession({...session,planScope:false},hostId));
 assert.throws(()=>protectedSession({...session,tokens:{...session.tokens,scope:"openid"}},hostId));
 assert.ok(sshArgs("owner@private-vm","--import").includes("StrictHostKeyChecking=yes"));
 for(const alias of ["-oProxyCommand=bad","host;cat","host name","host\nbad"])assert.throws(()=>sshArgs(alias,"--import"));
 assert.throws(()=>sshArgs("private-vm","--run"));
});
test("private VM session files are owner-only, atomic and reject links or permissive modes",{skip:process.platform==="win32"},()=>{
 const root=mkdtempSync(join(tmpdir(),"agency-vm-test-")),dir=privateDirectory(join(root,"private")),path=join(dir,"session.json");
 try{
   assert.equal(readPrivate(path),null);writePrivate(path,{fixture:"first"});assert.equal(lstatSync(path).mode&0o777,0o600);
   writePrivate(path,{fixture:"rotated"});assert.deepEqual(readPrivate(path),{fixture:"rotated"});
   chmodSync(path,0o644);assert.throws(()=>readPrivate(path));chmodSync(path,0o600);
   const link=join(dir,"link.json");symlinkSync(path,link);assert.throws(()=>readPrivate(link));
   chmodSync(dir,0o755);assert.throws(()=>privateDirectory(dir));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test("private VM service uses no provider on standby and stops on failed receipt without retry",async()=>{
 const cap="12345678-1234-4234-8234-123456789abc.12345678-1234-4234-8234-123456789abc."+"a".repeat(43);let polls=0,refreshes=0,models=0,runs=0,stops=0;
 await runPrivateVmService({credential:cap,session:{},sleep:async()=>{},log:()=>{},call:async x=>{assert.equal(x.runtimeKind,"private_vm_service");if(x.action==="runner_disconnect"){stops++;return {state:"standby"};}return ++polls===1?{state:"standby"}:{state:"assignment",credential:cap,sessionId:"fixture-session"};},refresh:async s=>{refreshes++;return s;},catalog:async()=>{models++;return [];},run:async()=>{runs++;return {outcome:"quota_or_rate_limit"};}});
 assert.deepEqual([polls,refreshes,models,runs,stops],[2,1,1,1,1]);
});
