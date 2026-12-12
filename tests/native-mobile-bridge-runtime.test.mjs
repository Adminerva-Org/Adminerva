import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const source=readFileSync(new URL("../apps/mobile/pilot/mobile-bridge-runtime.js",import.meta.url),"utf8");
const root="https://adminerva-org.github.io/Adminerva/";
const uid="verified-uid",token="synthetic-grant-".repeat(4);
function load({kind="android",page="mobile-session.html",frame=true,origin="https://adminerva-org.github.io",channel="restricted-pilot",badge="false",zipPicker="false",zipSave="false",documentSave="false",iosFiles="false",admissionPicker="false",zipRespond,respond}={}){
 const calls=[],fileCalls=[],window={};
 const reply=request=>{calls.push(request);return respond?respond(request):request.action==="consume"?{uid,customToken:token}:{accepted:true};};
 const transport={postMessage(raw){const request=JSON.parse(raw);queueMicrotask(()=>transport.onmessage?.({data:JSON.stringify({id:"stale",accepted:false})}));queueMicrotask(()=>transport.onmessage?.({data:JSON.stringify({...reply(request),id:request.id})}));}};
 window.top=frame?window:{};
 if(zipPicker==="true"||documentSave==="true"||admissionPicker==="true"){
  const fileTransport={postMessage(raw){
   fileCalls.push(raw);const id=raw.split(":")[1];
   Promise.resolve(zipRespond?.(raw)||{state:"selected",base64:"UEsDBA=="}).then(result=>
    fileTransport.onmessage?.({data:JSON.stringify({...result,id})}));
  }};
  window.AdminervaStudioFileTransport=fileTransport;
 }
 if(kind==="android")window.AdminervaGrantTransport=transport;
 else {
  window.webkit={messageHandlers:{AdminervaGrantTransport:{postMessage:async request=>reply(request)}}};
  if(iosFiles==="true")window.webkit.messageHandlers.AdminervaStudioFileTransport={postMessage:async raw=>{
   fileCalls.push(raw);const id=raw.split(":")[1];
   const result=await (zipRespond?.(raw)||{state:"selected",base64:"UEsDBA=="});
   return {...result,id};
  }};
 }
 const location=new URL(root+page);
 const context=vm.createContext({window,location,setTimeout,clearTimeout});
 vm.runInContext(source.replace("/*__NATIVE_CONFIG__*/",JSON.stringify({kind,channel,uid,origin,badge,zipPicker,zipSave,documentSave,iosFiles,admissionPicker,prefix:"/Adminerva/",bootstrap:root+"mobile-session.html",version:"0.2.0"})),context);
 return {api:window.adminervaClient,calls,fileCalls};
}
test("both native document adapters expose a transient one-use grant only on the bootstrap",async()=>{
 for(const kind of ["android","ios"]){
  const {api,calls}=load({kind});
  assert.equal(api.accountUid,uid);
  assert.equal(await api.confirmSignIn(uid),false);
  assert.equal((await api.consumeSignInGrant()).customToken,token);
  assert.equal(await api.consumeSignInGrant(),null);
  assert.equal(await api.confirmSignIn("wrong"),false);
  assert.equal(await api.confirmSignIn(uid),true);
  assert.equal(await api.confirmSignIn(uid),false);
  assert.deepEqual(calls.map(x=>x.action),["consume","confirm"]);
 }
});
test("post-bootstrap pages receive a revoke-only bridge and concurrent revocation is idempotent",async()=>{
 for(const kind of ["android","ios"]){
  const {api,calls}=load({kind,page:"student-home.html"});
  assert.equal(api.consumeSignInGrant,undefined);
  assert.equal(api.confirmSignIn,undefined);
  await Promise.all([api.reportSignedOut(),api.reportSignedOut()]);
  assert.deepEqual(calls.map(x=>x.action),["revoke"]);
 }
});
test("wrong origin, subframe, excluded route and malformed profile do not receive a bridge",()=>{
 for(const options of [{frame:false},{origin:"https://evil.example"},{page:"login.html"},{page:"native-connect.html"},{page:"mobile-session.html?unexpected=1"},{page:"not-a-page.js"},{channel:"public-preview"}]){
  assert.equal(load(options).api,undefined);
 }
});
test("failed revocation can be retried without reopening credential consumption",async()=>{
 let count=0;
 const {api}=load({kind:"ios",respond:request=>request.action==="revoke"?{accepted:++count===2}:{uid,customToken:token}});
 await assert.rejects(api.reportSignedOut());
 assert.equal(await api.consumeSignInGrant(),null);
 assert.equal(await api.reportSignedOut(),true);
 assert.equal(count,2);
});

test("count-only badge messages are available only in a configured private workspace",async()=>{
 for(const kind of ["android","ios"]){
  assert.equal(load({kind,badge:"true"}).api.setNotificationBadge,undefined);
  assert.equal(load({kind,page:"student-home.html",channel:"engineering-test",badge:"true"}).api.setNotificationBadge,undefined);
  const {api,calls}=load({kind,page:"student-home.html",badge:"true"});
  assert.equal(await api.setNotificationBadge("other",7),false);
  for(const value of [-1,100,1.5,"2",true])assert.equal(await api.setNotificationBadge(uid,value),false);
  assert.equal(await api.setNotificationBadge(uid,7),true);
  assert.deepEqual(calls.map(({action,uid,count})=>({action,uid,count})),[{action:"badge",uid,count:7}]);
  await api.reportSignedOut();
  assert.equal(await api.setNotificationBadge(uid,4),false);
 }
});

test("integrated mobile Companion is Studio-only, status-only, and unavailable after sign-out",async()=>{
 const disabled={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const kind of ["android","ios"]){
  for(const options of [{},{page:"student-home.html"},{page:"student-playground.html",channel:"engineering-test"}])
   assert.equal(load({kind,...options}).api.getCompanionStatus,undefined);
  const {api,calls}=load({kind,page:"student-playground.html?assessment=task",respond:request=>request.action==="companion-status"?{...disabled,unexpected:"ignored"}:{accepted:true}});
  const result=await api.getCompanionStatus();
  assert.deepEqual(JSON.parse(JSON.stringify(result)),disabled);
  assert.equal(calls[0].uid,"");assert.deepEqual(Object.keys(calls[0]).sort(),["action","id","uid"]);
  await api.reportSignedOut();assert.equal(await api.getCompanionStatus(),null);
  const forged=load({kind,page:"student-playground.html",respond:()=>({...disabled,captureActive:true})});
  assert.equal(await forged.api.getCompanionStatus(),null);
 }
});
test("late mobile status response is discarded after sign-out begins",async()=>{
 for(const kind of ["android","ios"]){
  const disabled={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
  const {api}=load({kind,page:"student-playground.html",respond:request=>request.action==="companion-status"?disabled:{accepted:true}});
  const pending=api.getCompanionStatus(),closing=api.reportSignedOut();
  assert.equal(await pending,null);await closing;
 }
});

test("Android ZIP picker is scoped to the restricted school Studio and returns bounded data only",async()=>{
 for(const options of [{kind:"ios"},{page:"mobile-session.html"},{page:"student-home.html"},{channel:"engineering-test"},{zipPicker:"false"},{frame:false}]){
  const {api}=load({page:"student-playground.html",zipPicker:"true",...options});
  assert.equal(api?.pickStudioZip,undefined);
 }
 const h=load({page:"student-playground.html",zipPicker:"true"});
 const result=await h.api.pickStudioZip();
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{state:"selected",base64:"UEsDBA=="});
 assert.deepEqual(h.fileCalls,["pick:1"]);assert.deepEqual(h.calls,[]);
 for(const reply of [{state:"selected",base64:"../secret"},{state:"selected",base64:"A".repeat(4000004)}]){
  const bad=load({page:"student-playground.html",zipPicker:"true",zipRespond:()=>reply});
  assert.equal((await bad.api.pickStudioZip()).state,"invalid");
 }
 const canceled=load({page:"student-playground.html",zipPicker:"true",zipRespond:()=>({state:"canceled"})});
 assert.equal((await canceled.api.pickStudioZip()).state,"canceled");
});
test("pending Android ZIP picker never serializes or blocks sign-out",async()=>{
 let finish;const pending=new Promise(resolve=>finish=resolve);
 const h=load({page:"student-playground.html",zipPicker:"true",zipRespond:()=>pending});
 const picked=h.api.pickStudioZip();
 assert.equal((await h.api.pickStudioZip()).state,"unavailable");
 await h.api.reportSignedOut();assert.deepEqual(h.calls.map(x=>x.action),["revoke"]);
 finish({state:"selected",base64:"UEsDBA=="});
 assert.equal((await picked).state,"unavailable");
 assert.equal((await h.api.pickStudioZip()).state,"unavailable");
});

test("Android Save As requires a current scope after selection and commits only once",async()=>{
 const options={page:"student-playground.html",zipPicker:"true",zipSave:"true",
  zipRespond:raw=>({state:raw.startsWith("save:")?"ready":raw.startsWith("write:")?"saved":"canceled"})};
 const h=load(options);
 assert.equal((await h.api.saveStudioZip("../secret.zip","UEsDBA==",()=>true)).state,"unavailable");
 assert.equal((await h.api.saveStudioZip("Project.zip","A".repeat(4000004),()=>true)).state,"unavailable");
 assert.deepEqual(h.fileCalls,[]);
 assert.equal((await h.api.saveStudioZip("Project.zip","UEsDBA==",()=>true)).state,"saved");
 assert.deepEqual(h.fileCalls,["save:1:Project.zip","write:1:UEsDBA=="]);
 let checks=0;
 assert.equal((await h.api.saveStudioZip("Project.zip","UEsDBA==",()=>++checks===1)).state,"canceled");
 assert.deepEqual(h.fileCalls.slice(2),["save:2:Project.zip","cancel:2"]);
 for(const patch of [{kind:"ios"},{channel:"engineering-test"},{page:"student-home.html"},{zipSave:"false"}])
  assert.equal(load({...options,...patch}).api?.saveStudioZip,undefined);
});
test("Android Save As cancels after late sign-out or canceled destination",async()=>{
 let finish;const selected=new Promise(resolve=>finish=resolve);
 const h=load({page:"student-playground.html",zipPicker:"true",zipSave:"true",
  zipRespond:raw=>raw.startsWith("save:")?selected:{state:"canceled"}});
 const saving=h.api.saveStudioZip("Project.zip","UEsDBA==",()=>true);
 assert.equal((await h.api.pickStudioZip()).state,"unavailable");
 await h.api.reportSignedOut();
 finish({state:"ready"});
 assert.equal((await saving).state,"unavailable");
 assert.deepEqual(h.fileCalls,["save:1:Project.zip","cancel:1"]);
 assert.deepEqual(h.calls.map(x=>x.action),["revoke"]);
 const c=load({page:"student-playground.html",zipPicker:"true",zipSave:"true",zipRespond:()=>({state:"canceled"})});
 assert.equal((await c.api.saveStudioZip("Project.zip","UEsDBA==",()=>true)).state,"canceled");
 assert.ok(!c.fileCalls.some(x=>x.startsWith("write:")));
});

test("school document Save As is route-scoped, excludes ZIP import and uses two-phase commit",async()=>{
 const options={page:"teacher-advisory.html",documentSave:"true",
  zipRespond:raw=>({state:raw.startsWith("save:")?"ready":raw.startsWith("write:")?"saved":"canceled"})};
 for(const page of ["teacher-advisory.html","class-record.html"]){
  const h=load({...options,page});
  assert.equal(h.api.pickStudioZip,undefined);
  assert.equal(h.api.saveStudioZip,undefined);
  for(const filename of ["../private.csv","private.zip","private.pdf","private.exe"])
   assert.equal((await h.api.saveSchoolDocument(filename,"UEsDBA==",()=>true)).state,"unavailable");
  assert.deepEqual(h.fileCalls,[]);
  assert.equal((await h.api.saveSchoolDocument("report.xlsx","UEsDBA==",()=>true)).state,"saved");
  assert.deepEqual(h.fileCalls,["save:1:report.xlsx","write:1:UEsDBA=="]);
  let checks=0;
  assert.equal((await h.api.saveSchoolDocument("report.csv","YSxi",()=>++checks===1)).state,"canceled");
  assert.deepEqual(h.fileCalls.slice(2),["save:2:report.csv","cancel:2"]);
 }
 for(const patch of [{page:"student-playground.html"},{page:"school-admin.html"},{page:"mobile-session.html"},{kind:"ios"},{frame:false},{channel:"engineering-test"}])
  assert.equal(load({...options,...patch}).api?.saveSchoolDocument,undefined);
});

test("Registrar routes permit only admitted evidence formats and tabular exports",async()=>{
 const options={documentSave:"true",zipRespond:raw=>({state:raw.startsWith("save:")?"ready":raw.startsWith("write:")?"saved":"canceled"})};
 for(const page of ["school-enrollment.html","school-student-records.html"]){
  const h=load({...options,page});
  assert.equal(h.api.pickStudioZip,undefined);assert.equal(h.api.saveStudioZip,undefined);
  for(const name of ["admission-document.pdf","admission-document.jpg","admission-document.png","internal-report.xlsx","academic-record.csv"])
   assert.equal((await h.api.saveSchoolDocument(name,"UEsDBA==",()=>true)).state,"saved");
  for(const name of ["private.zip","private.html","../private.pdf"])
   assert.equal((await h.api.saveSchoolDocument(name,"UEsDBA==",()=>true)).state,"unavailable");
  assert.equal(h.fileCalls.filter(x=>x.startsWith("write:")).length,5);
 }
});

test("iOS opt-in file replies reuse the scoped Studio and Registrar protocol",async()=>{
 const options={kind:"ios",iosFiles:"true",zipPicker:"true",zipSave:"true",documentSave:"true",
  zipRespond:raw=>raw.startsWith("pick:")?{state:"selected",base64:"UEsDBA=="}:
   {state:raw.startsWith("save:")?"ready":raw.startsWith("write:")?"saved":"canceled"}};
 const studio=load({...options,page:"student-playground.html"});
 assert.equal((await studio.api.pickStudioZip()).base64,"UEsDBA==");
 assert.equal((await studio.api.saveStudioZip("Project.zip","UEsDBA==",()=>true)).state,"saved");
 assert.deepEqual(studio.fileCalls,["pick:1","save:2:Project.zip","write:2:UEsDBA=="]);
 assert.equal(studio.api.saveSchoolDocument,undefined);
 for(const page of ["teacher-advisory.html","class-record.html","school-enrollment.html","school-student-records.html"]){
  const h=load({...options,page});
  assert.equal(h.api.pickStudioZip,undefined);
  assert.equal((await h.api.saveSchoolDocument("Report.xlsx","UEsDBA==",()=>true)).state,"saved");
  const registrar=page.startsWith("school-");
  assert.equal((await h.api.saveSchoolDocument("Evidence.pdf","JVBERi0=",()=>true)).state,registrar?"saved":"unavailable");
 }
 for(const patch of [{iosFiles:"false"},{channel:"engineering-test"},{page:"mobile-session.html"},{page:"student-home.html"},{frame:false}]){
  const h=load({...options,page:"student-playground.html",...patch});
  assert.equal(h.api?.pickStudioZip,undefined);
  assert.equal(h.api?.saveStudioZip,undefined);
 }
});
test("iOS pending import/export replies are independent of revoke and never leak after closure",async()=>{
 let resolvePick;const pending=new Promise(resolve=>resolvePick=resolve);
 const h=load({kind:"ios",iosFiles:"true",page:"student-playground.html",zipPicker:"true",zipSave:"true",zipRespond:()=>pending});
 const operation=h.api.pickStudioZip();
 assert.equal((await h.api.saveStudioZip("Project.zip","UEsDBA==",()=>true)).state,"unavailable");
 await h.api.reportSignedOut();
 resolvePick({state:"selected",base64:"UEsDBA=="});
 assert.equal((await operation).state,"unavailable");
 assert.deepEqual(h.calls.map(x=>x.action),["revoke"]);
 const c=load({kind:"ios",iosFiles:"true",page:"class-record.html",documentSave:"true",
  zipRespond:raw=>({state:raw.startsWith("save:")?"ready":"canceled"})});
 assert.equal((await c.api.saveSchoolDocument("Report.csv","YSxi",()=>true)).state,"canceled");
 let checks=0;
 assert.equal((await c.api.saveSchoolDocument("Report.csv","YSxi",()=>++checks===1)).state,"canceled");
 assert.deepEqual(c.fileCalls,["save:1:Report.csv","write:1:YSxi","save:2:Report.csv","cancel:2"]);
});

test("admission selection is restricted to Enrollment and shares the native single flight",async()=>{
 for(const kind of ["android","ios"]){
  const options={kind,iosFiles:"true",admissionPicker:"true",documentSave:"true",page:"school-enrollment.html"};
  const h=load({...options,zipRespond:()=>({state:"selected",base64:"JVBERi0="})});
  assert.equal((await h.api.pickAdmissionDocument()).base64,"JVBERi0=");
  assert.deepEqual(h.fileCalls,["pick-admission:1"]);
  for(const patch of [{page:"school-student-records.html"},{page:"student-playground.html"},{page:"mobile-session.html"},{frame:false},{channel:"engineering-test"},{admissionPicker:"false"}])
   assert.equal(load({...options,...patch}).api?.pickAdmissionDocument,undefined);
  const oversized=load({...options,zipRespond:()=>({state:"selected",base64:"A".repeat(2796208)})});
  assert.equal((await oversized.api.pickAdmissionDocument()).state,"invalid");
  let finish;const pending=new Promise(resolve=>finish=resolve);
  const closed=load({...options,zipRespond:()=>pending});
  const selection=closed.api.pickAdmissionDocument();
  assert.equal((await closed.api.saveSchoolDocument("Report.csv","YSxi",()=>true)).state,"unavailable");
  await closed.api.reportSignedOut();finish({state:"selected",base64:"JVBERi0="});
  assert.equal((await selection).state,"unavailable");
  assert.deepEqual(closed.calls.map(x=>x.action),["revoke"]);
 }
});
