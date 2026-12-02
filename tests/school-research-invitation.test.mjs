import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const require=createRequire(import.meta.url);
const {rowKey}=require("../functions/school-academics.js");
const {createSchoolResearchInvitationService,validatedConfig,validPrefill,queryBridge,bridgeFailureMessage}=require("../functions/school-research-invitation.js");
const SCHOOL="research-school",ROOT="schools/"+SCHOOL+"/",UID="student-1",PERSON="person-1",OFFERING="java-11-a",NOW=Date.UTC(2026,11,2),CODE="ADM-1234ABCD";
const config={enabled:true,authorizationConfirmed:true,studyId:"research-study",waveId:"initial",startsAt:NOW-1,endsAt:NOW+86400000,offeringIds:[OFFERING],bridgeUrl:"https://script.google.com/macros/s/example/exec",bridgeSecret:"a".repeat(64)};
const participant=ROOT+"research_studies/research-study/participants/"+PERSON;
const request=(action,extra={},uid=UID)=>({auth:{uid,token:{email:uid+"@example.test",email_verified:true}},data:{schoolId:SCHOOL,action,...extra}});
const url=code=>"https://docs.google.com/forms/d/e/example/viewform?usp=pp_url&entry.123="+code;
function fixture(){
 const records=new Map([
  ["platform_schools/"+SCHOOL,{state:"active"}],
  [ROOT+"memberships/"+UID,{schoolId:SCHOOL,status:"active",roles:["student"],personId:PERSON}],
  [ROOT+"memberships/admin-1",{schoolId:SCHOOL,status:"active",roles:["school_admin"]}],
  [ROOT+"people/"+PERSON,{schoolId:SCHOOL,kind:"student",status:"active",authUid:UID}],
  [ROOT+"enrollments/e1",{schoolId:SCHOOL,personId:PERSON,status:"active",offeringId:OFFERING}],
  [ROOT+"course_offerings/"+OFFERING,{schoolId:SCHOOL,status:"active"}],
  [ROOT+"research_studies/home_invitation",{...config}]
 ]);
 const snapshot=path=>({exists:records.has(path),data:()=>records.get(path)});
 const set=(path,value,options)=>records.set(path,options?.merge?{...records.get(path),...value}:value);
 const db={doc(path){return {path,get:async()=>snapshot(path),set:async(v,o)=>set(path,v,o)};},
  collection(path){return {where:(field,op,value)=>({limit:n=>({get:async()=>{
   const docs=[...records].filter(([k,v])=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1&&v[field]===value).slice(0,n).map(([k])=>snapshot(k));return {size:docs.length,docs};
  }})})};},
  runTransaction:async cb=>cb({get:async ref=>snapshot(ref.path),create:(ref,v)=>{assert.equal(records.has(ref.path),false);set(ref.path,v);},set:(ref,v,o)=>set(ref.path,v,o)})
 };
 let completed=false,broken=false,calls=0;
 const fetcher=async(target,opts)=>{
  calls++;assert.equal(target,config.bridgeUrl);const input=JSON.parse(opts.body);
  assert.equal(input.secret,config.bridgeSecret);assert.match(input.code,/^ADM-[A-F0-9]{8}$/);
  if(broken)throw Error("unavailable");
  return {ok:true,json:async()=>({ok:true,completed,url:url(input.code),rawAnswers:["not returned"]})};
 };
 return {records,api:createSchoolResearchInvitationService({db,now:()=>NOW,makeCode:()=>CODE,fetcher}),
  complete:()=>{completed=true;},breakBridge:()=>{broken=true;},calls:()=>calls};
}
test("school-scoped eligibility, optional code creation and confirmed completion",async()=>{
 const f=fixture();
 assert.deepEqual(await f.api(request("status")),{state:"invited"});
 assert.equal(f.records.has(participant),false);
 assert.equal(f.calls(),0);
 assert.deepEqual(await f.api(request("open")),{state:"invited",url:url(CODE),code:CODE});
 assert.equal(f.records.get(participant).code,CODE);
 assert.equal(f.records.get(ROOT+"research_studies/research-study/codes/"+CODE).personId,PERSON);
 assert.deepEqual(await f.api(request("status")),{state:"invited",checkRequired:true});
 assert.equal(f.calls(),1,"initial status must not wait for Google");
 assert.equal((await f.api(request("open"))).code,CODE);
 f.complete();
 assert.deepEqual(await f.api(request("check")),{state:"completed"});
 const calls=f.calls();f.breakBridge();
 assert.deepEqual(await f.api(request("status")),{state:"completed"});
 assert.equal(f.calls(),calls,"verified completion avoids subsequent slow bridge checks");
 f.records.get(ROOT+"research_studies/home_invitation").waveId="followup";
 assert.deepEqual(await f.api(request("status")),{state:"invited",checkRequired:true});
 assert.deepEqual(await f.api(request("check")),{state:"unavailable"});
 assert.equal(Object.keys(f.records.get(participant)).includes("rawAnswers"),false);
});
test("dismissal is not consent or completion and never needs an issued code",async()=>{
 const f=fixture();
 assert.deepEqual(await f.api(request("dismiss")),{state:"dismissed"});
 assert.deepEqual(await f.api(request("status")),{state:"dismissed"});
 assert.equal(f.records.get(participant).code,undefined);
 assert.deepEqual(await f.api(request("reopen")),{state:"invited"});
 assert.deepEqual(await f.api(request("status")),{state:"invited"});
 assert.equal(f.calls(),0);
});
test("other schools, expired studies and noneligible learners cannot claim a code",async()=>{
 const f=fixture();
 await assert.rejects(f.api(request("open",{schoolId:"other-school"})),/access to this school/);
 await assert.rejects(f.api(request("open",{code:"ADM-AAAAAAAA"})),/Invalid research invitation request/);
 f.records.get(ROOT+"enrollments/e1").offeringId="different-class";
 assert.deepEqual(await f.api(request("open")),{state:"inactive"});
 f.records.get(ROOT+"enrollments/e1").offeringId=OFFERING;
 f.records.get(ROOT+"research_studies/home_invitation").endsAt=NOW;
 assert.deepEqual(await f.api(request("status")),{state:"inactive"});
 assert.equal(f.records.has(participant),false);
});
test("bridge failure never falsely reports completion",async()=>{
 const f=fixture();
 await f.api(request("open"));f.breakBridge();
 assert.deepEqual(await f.api(request("status")),{state:"invited",checkRequired:true});
 assert.deepEqual(await f.api(request("check")),{state:"unavailable"});
 assert.equal(f.records.get(participant).homeReceiptScope,undefined);
});
test("school administrator verifies bridge and classes, secrets never return",async()=>{
 const f=fixture();
 await assert.rejects(f.api(request("set_config",config)),/not granted/);
 const result=await f.api(request("set_config",config,"admin-1"));
 assert.equal(result.config.enabled,true);
 assert.equal(result.config.bridgeConfigured,true);
 assert.equal("bridgeSecret" in result.config,false);
 assert.equal("bridgeUrl" in (await f.api(request("get_config",{},"admin-1"))).config,false);
 await assert.rejects(f.api(request("set_config",{...config,offeringIds:["missing"]},"admin-1")),/Every selected class/);
 await f.api(request("set_config",{enabled:false},"admin-1"));
 assert.deepEqual(await f.api(request("status")),{state:"inactive"});
});
test("strict bridge URLs, prefilled code and redirect protection",async()=>{
 assert.equal(validatedConfig({...config,bridgeUrl:"https://evil.test/macros/s/x/exec"},NOW),null);
 const workspace="https://script.google.com/a/macros/school.example.edu.ph/s/deployment_123/exec";
 assert.equal(validatedConfig({...config,bridgeUrl:workspace},NOW).bridgeUrl,workspace);
 for(const bridgeUrl of [workspace+"?x=1",workspace+"#secret",workspace.replace("script.google.com","script.google.com.evil.test"),workspace.replace("school.example.edu.ph","../other"),workspace.replace("/exec","/dev"),workspace.replace("https://","https://user@")]){
  assert.equal(validatedConfig({...config,bridgeUrl},NOW),null,bridgeUrl);
 }

 assert.equal(validPrefill(url(CODE),CODE),true);
 assert.equal(validPrefill("https://docs.google.com/forms/d/e/x/viewform?entry.123=wrong",CODE),false);
 await assert.rejects(queryBridge(config,CODE,async()=>({status:302,headers:{get:()=>"https://evil.test/"}})),/verification: redirect/);
 let n=0;const result=await queryBridge(config,CODE,async(target,opts)=>{
  if(++n===1)return {status:302,headers:{get:()=>"https://script.googleusercontent.com/macros/echo?test=1"}};
  assert.equal(opts.method,"GET");assert.equal(opts.body,undefined);
  return {ok:true,json:async()=>({ok:true,completed:true,url:url(CODE)})};
 });
 assert.deepEqual(result,{completed:true,url:url(CODE)});
});
test("student Home includes voluntary bypass and no client-controlled completion",()=>{
 const html=readFileSync("student-home.html","utf8"),source=readFileSync("js/core/research-home-invitation.mjs","utf8");
 assert.match(html,/Continue to regular Home/);
 assert.match(html,/Participation is voluntary/);
 assert.match(html,/research-home-invitation\.mjs/);
 assert.match(source,/data\.state==="completed"/);
 assert.doesNotMatch(source,/localStorage\.setItem/);
});

test("verification diagnostics distinguish Google login, rejected key/form, and unexpected reply without disclosing data",async()=>{
 const cases=[
  [{status:302,headers:{get:()=>"https://accounts.google.com/signin"}},/requires a sign-in/],
  [{ok:false,status:403},/requires a sign-in/],
  [{ok:true,json:async()=>({ok:false})},/same project/],
  [{ok:true,json:async()=>{throw Error("private raw body");}},/did not return a bridge response/],
  [{ok:true,json:async()=>({ok:true,completed:false,url:"https://evil.test/"})},/invalid completion response/]
 ];
 for(const [reply,expected] of cases){
  await assert.rejects(queryBridge(config,CODE,async()=>reply),error=>{
   const message=bridgeFailureMessage(error);
   assert.match(message,expected);assert.doesNotMatch(message,/private raw body|evil\.test/);return true;
  });
 }
});
test("research setup reports result near save, preserves masked key on error, and ignores repeat school-ready",()=>{
 const source=readFileSync("js/school-admin/research-home-setup.mjs","utf8");
 const html=readFileSync("school-admin.html","utf8");
 assert.match(html,/data-research-result hidden role="status"/);
 assert.match(source,/Your entered key is still masked/);
 assert.match(source,/finally\{if\(current\(id\)\)lock\(false\);\}/);
 assert.match(source,/if\(schoolId===d.schoolId&&uid===auth.currentUser\?\.uid\)return/);
});

test("student UI checks slow external receipts separately from initial Home admission",()=>{
 const source=readFileSync("js/core/research-home-invitation.mjs","utf8");
 const admin=readFileSync("js/school-admin/research-home-setup.mjs","utf8");
 const backend=readFileSync("functions/school-research-invitation.js","utf8");
 assert.match(source,/timeout:45000/);
 assert.match(admin,/timeout:45000/);
 assert.match(backend,/BRIDGE_TIMEOUT_MS=25000/);
 assert.match(source,/followup=action==="status"&&data.checkRequired===true/);
 assert.match(source,/if\(followup\)void perform\("check"\)/);
 assert.match(source,/\+\+epoch;busy=false;normal\(true\)/);
});

function mountResearchHome(handler,{schools=["research-school"],tenantSchools=[{schoolId:"research-school",roles:["student"]}],href="https://example.test/student-home.html"}={}){
 const events=new Map(),requests=[],nodes=new Map();
 function element(hidden=false){
  const listeners=new Map();
  return {hidden,disabled:false,textContent:"",dataset:{},attrs:new Map(),
   addEventListener:(type,callback)=>listeners.set(type,callback),
   emit:(type)=>listeners.get(type)?.(),
   setAttribute(key,value){this.attrs.set(key,value);},
   removeAttribute(key){this.attrs.delete(key);delete this[key];},
   focus(){}};
 }
 for(const name of ["research-invitation","student-regular-home","adminerva-nav","research-reopen","research-recovery","research-recovery-note","status","open","skip","check","code","link"])nodes.set(name,element(["research-invitation","research-reopen","open","check","code","link"].includes(name)));
 const get=name=>nodes.get(name),panel=get("research-invitation"),nav=get("adminerva-nav");
 panel.querySelector=selector=>get(selector==="[role=status]"?"status":selector.slice(15,-1));
 nav.dataset={verifiedRole:"student",platformAdmin:"false",verifiedStudentSchools:JSON.stringify(schools)};
 const auth={currentUser:{uid:"student-1"},onAuthStateChanged(callback){this.callback=callback;}};
 const document={getElementById:get,hidden:false,addEventListener:(name,callback)=>events.set(name,callback),dispatchEvent:event=>events.get(event.type)?.(event)};
 const api=async input=>{requests.push(input.action);return {data:await handler(input.action,input.schoolId)};};
 const tenantApi=async()=>{requests.push("tenantSchools");return {data:{schools:tenantSchools}};};
 const source=readFileSync("js/core/research-home-invitation.mjs","utf8").replace(/^import .*;$/gm,"");
 vm.runInNewContext(source,{document,auth,app:{},getFunctions:()=>{},httpsCallable:(_fn,name)=>name==="tenantSchools"?tenantApi:api,location:{href},history:{state:null,replaceState(){}},sessionStorage:{getItem:()=>null},URL,CustomEvent:class{constructor(type){this.type=type;}},setTimeout:()=>1,clearTimeout:()=>{}});
 return {get,requests,auth,document,events,flush:()=>new Promise(resolve=>setImmediate(resolve))};
}
test("research Home progresses from prepare to open to check, then restores Home without duplicate controls",async()=>{
 const f=mountResearchHome(action=>action==="open"?{state:"invited",url:url(CODE),code:CODE}:action==="check"?{state:"completed"}:{state:"invited"});
 await f.flush();
 assert.equal(f.get("student-regular-home").hidden,true);
 assert.equal(f.get("open").hidden,false);
 assert.equal(f.get("check").hidden,true);
 f.get("open").emit("click");await f.flush();
 assert.equal(f.get("open").hidden,true);
 assert.equal(f.get("link").hidden,false);
 assert.equal(f.get("check").hidden,true);
 f.get("link").emit("click");
 assert.equal(f.get("check").hidden,false);
 f.get("check").emit("click");await f.flush();
 assert.equal(f.get("student-regular-home").hidden,false);
 assert.equal(f.get("research-invitation").hidden,true);
 assert.equal(f.get("link").href,undefined);
 assert.equal(f.get("code").textContent,"");
});
test("leaving the invitation while a slow request runs prevents a stale response from reopening it",async()=>{
 let resolveOpen;
 const f=mountResearchHome(action=>action==="open"?new Promise(resolve=>{resolveOpen=resolve;}):action==="dismiss"?{state:"dismissed"}:{state:"invited"});
 await f.flush();
 f.get("open").emit("click");await f.flush();
 f.get("skip").emit("click");
 assert.equal(f.get("student-regular-home").hidden,false);
 resolveOpen({state:"invited",url:url(CODE),code:CODE});await f.flush();
 assert.equal(f.get("research-invitation").hidden,true);
 assert.equal(f.get("code").textContent,"");
 assert.deepEqual(f.requests,["status","open","dismiss"]);
});
test("inactive and already completed students retain normal Home without survey controls",async()=>{
 for(const state of ["inactive","completed"]){
  const f=mountResearchHome(()=>({state}));await f.flush();
  assert.equal(f.get("student-regular-home").hidden,false);
  assert.equal(f.get("research-invitation").hidden,true);
  assert.equal(f.get("research-reopen").hidden,true);
 }
});
test("research styles stay scoped to the two research surfaces and preserve responsive controls",()=>{
 const css=readFileSync("css/research-invitation.css","utf8");
 assert.match(css,/#school-research-setup input\[type=checkbox\]/);
 assert.match(css,/min-height:0!important/);
 assert.match(css,/@media\(max-width:480px\)/);
 for(const page of ["student-home.html","school-admin.html"])assert.match(readFileSync(page,"utf8"),/css\/research-invitation\.css/);
 assert.doesNotMatch(css,/^body\b|^main\b|^\.av-panel\b/m);
});

test("canonical selected enrollment remains visible even when earlier enrollment history exceeds the old limit",async()=>{
 const f=fixture(),key=ROOT+"enrollments/"+rowKey(PERSON,OFFERING);
 const current=f.records.get(ROOT+"enrollments/e1");f.records.delete(ROOT+"enrollments/e1");
 for(let i=0;i<120;i++)f.records.set(ROOT+"enrollments/history-"+i,{...current,status:"ended",offeringId:"old-"+i});
 f.records.set(key,current);
 assert.deepEqual(await f.api(request("status")),{state:"invited"});
 f.records.set(key,{...current,schoolId:"other-school"});
 assert.deepEqual(await f.api(request("status")),{state:"unavailable",reason:"enrollment_lookup"});
 assert.equal(f.records.has(participant),false);
});
test("unlinked student record does not get a research code and reports actionable state",async()=>{
 const f=fixture();
 f.records.get(ROOT+"memberships/"+UID).personId=null;
 assert.deepEqual(await f.api(request("status")),{state:"unavailable",reason:"student_record"});
 assert.deepEqual(await f.api(request("open")),{state:"unavailable",reason:"student_record"});
 assert.equal(f.records.has(participant),false);
});
test("failed Home admission is retryable without leaving regular Home",async()=>{
 let attempt=0;
 const f=mountResearchHome(()=>{if(++attempt===1)throw Error("temporary unavailable");return {state:"invited"};});
 await f.flush();
 assert.equal(f.get("student-regular-home").hidden,false);
 assert.equal(f.get("research-reopen").hidden,false);
 assert.equal(f.get("research-reopen").textContent,"Check research invitation");
 f.get("research-reopen").emit("click");await f.flush();
 assert.equal(f.get("research-invitation").hidden,false);
 assert.deepEqual(f.requests,["status","tenantSchools","status"]);
});
test("fresh school lookup recovers a missing admission list",async()=>{
 const f=mountResearchHome(()=>({state:"invited"}),{schools:[]});await f.flush();
 assert.equal(f.get("research-invitation").hidden,false);
 assert.deepEqual(f.requests,["tenantSchools","status"]);
});
test("explicit school-specific entry delegates eligibility to server, never issues a code by itself",async()=>{
 const f=mountResearchHome((action,schoolId)=>{assert.equal(schoolId,"research-school");assert.equal(action,"status");return {state:"inactive"};},{schools:[],href:"https://example.test/student-home.html?research=1&schoolId=research-school"});
 await f.flush();
 assert.deepEqual(f.requests,["status"]);
 assert.equal(f.get("student-regular-home").hidden,false);
 assert.match(f.get("research-recovery-note").textContent,/No active research invitation/);
 assert.equal(f.get("code").textContent,"");
});
test("missing canonical account link remains retryable and does not expose survey code",async()=>{
 const f=mountResearchHome(()=>({state:"unavailable",reason:"student_record"}));await f.flush();
 assert.equal(f.get("student-regular-home").hidden,false);
 assert.equal(f.get("research-reopen").hidden,false);
 assert.match(f.get("research-recovery-note").textContent,/school student record could not be verified/);
 assert.equal(f.get("code").textContent,"");
});
