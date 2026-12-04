import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createBridge,runFixture} from "../runtime/local-java/lab-bridge.mjs";
const require=createRequire(import.meta.url);
const {createRuntimeLab}=require("../functions/platform-runtime-lab.js");
function fixture(){
 let now=100000,admin=true,disabled=false;const docs=new Map();
 const snap=key=>({exists:key==="platform_admins/owner"?admin:docs.has(key),data:()=>key==="platform_admins/owner"?admin?{role:"platform_admin",status:"active"}:undefined:docs.get(key)});
 const db={doc:key=>({key,get:async()=>snap(key)}),runTransaction:async fn=>fn({get:async ref=>snap(ref.key),set:(ref,value)=>docs.set(ref.key,value)})};
 const api=createRuntimeLab({db,resolveUser:async()=>({email:"owner@example.test",emailVerified:true,disabled}),now:()=>now,random:()=>"a".repeat(43)});
 const req=(data,uid="owner")=>({auth:{uid,token:{email:uid+"@example.test",email_verified:true}},data});
 return {api,req,docs,advance:n=>now+=n,revoke:()=>admin=false,disable:()=>disabled=true};
}
test("only platform administrator can issue fixed, one-use grants",async()=>{
 const f=fixture(),{api,req,docs}=f;
 await assert.rejects(api.service(req({action:"status"},"school-admin")),e=>e.code==="permission-denied");
 await assert.rejects(api.service({data:{action:"status"}}),e=>e.code==="unauthenticated");
 await assert.rejects(api.service(req({action:"issue",fixture:"hello",source:"untrusted"})),e=>e.code==="invalid-argument");
 const grant=(await api.service(req({action:"issue",fixture:"hello"}))).grant;
 assert.equal([...docs.values()][0].hash.length,64);
 assert.ok(!JSON.stringify([...docs.values()]).includes(grant));
 await assert.rejects(api.service(req({action:"issue",fixture:"scanner"})),e=>e.code==="resource-exhausted");
 assert.deepEqual(await api.redeem({data:{grant}}),{fixture:"hello"});
 await assert.rejects(api.redeem({data:{grant}}),e=>e.code==="permission-denied");
});
test("expired and revoked grants cannot execute",async()=>{
 for(const invalidate of [f=>f.advance(120001),f=>f.revoke(),f=>f.disable()]){
  const f=fixture(),grant=(await f.api.service(f.req({action:"issue",fixture:"scanner"}))).grant;
  invalidate(f);await assert.rejects(f.api.redeem({data:{grant}}),e=>e.code==="permission-denied");
 }
});
test("native runner uses fixed filenames, no shell or arbitrary code, distinguishes compiler errors",async()=>{
 const calls=[],run=async (...args)=>{calls.push(args);return {code:0,stdout:args[0]==="java"?"42\n":"",stderr:""};};
 assert.equal((await runFixture("multifile",{run})).passed,true);
 assert.deepEqual(calls[0][1],["-encoding","UTF-8","Main.java","Helper.java"]);
 assert.deepEqual(calls[1][1].slice(0,2),["-Xmx64m","-cp"]);
 await assert.rejects(runFixture("arbitrary",{run}),/Unsupported test/);
 assert.equal((await runFixture("compile_error",{run:async()=>({code:null,stdout:"",stderr:"",reason:"ENOENT"})})).passed,false);
 assert.equal((await runFixture("compile_error",{run:async()=>({code:1,stdout:"",stderr:"syntax"})})).passed,true);
});
test("loopback bridge rejects wrong origins, extra source and unauthorized runs",async()=>{
 let calls=0;
 const server=createBridge({authorize:async grant=>{if(grant!=="valid")throw Error();return "hello";},run:async()=>{calls++;return {passed:true};}});
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const {port}=server.address(),base="http://127.0.0.1:"+port;
 // Node fetch can rewrite Host, so raw HTTP client supplies exact approved host.
 const {request}=await import("node:http");
 const send=(origin,body)=>new Promise((resolve,reject)=>{const r=request(base+"/run",{method:"POST",headers:{host:"127.0.0.1:47831",origin,"content-type":"application/json"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode));});r.on("error",reject);r.end(JSON.stringify(body));});
 try{
 assert.equal(await send("https://evil.example",{grant:"valid"}),403);
 assert.equal(await send("https://adminerva-org.github.io",{grant:"valid",source:"bad"}),400);
 assert.equal(await send("https://adminerva-org.github.io",{grant:"bad"}),400);
 assert.equal(calls,0);
 assert.equal(await send("https://adminerva-org.github.io",{grant:"valid"}),200);assert.equal(calls,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test("lab content is hidden until callable approval and student Studio is not routed through lab",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 assert.match(read("platform-runtime-lab.html"),/id="rtl-content" hidden/);
 assert.match(read("js/core/platform-runtime-lab.mjs"),/result.enabled!==true/);
 assert.match(read("js/core/auth-guard-v4-pilot.js"),/agency-headquarters\|platform-runtime-lab/);
 assert.doesNotMatch(read("js/student/playground.js"),/platformRuntimeLab|47831/);
});

test("real installed JDK compiles and executes all four synthetic fixtures", {skip:process.env.ADMINERVA_REAL_JDK_TEST!=="1"},async()=>{
 for(const id of ["hello","scanner","multifile","compile_error"]){const result=await runFixture(id);assert.equal(result.passed,true,JSON.stringify(result));}
});

import {FIXTURES as nativeFixtures} from "../runtime/local-java/lab-bridge.mjs";
import {FIXTURES as displayedFixtures} from "../js/core/platform-runtime-lab-fixtures.mjs";
test("Studio-like lab previews exactly the fixed programs executed natively",()=>{assert.deepEqual(displayedFixtures,nativeFixtures);const page=readFileSync(new URL("../platform-runtime-lab.html",import.meta.url),"utf8");assert.match(page,/playground-workspace\.css/);assert.match(page,/id="rtl-source"/);assert.match(page,/id="rtl-output"/);assert.doesNotMatch(page,/student\/playground\.js/);});

import {evaluateLabBrowserAccess} from "../js/core/platform-runtime-lab-policy.mjs";
test("lab developer-only browser eligibility uses verified platform callable response, not Student Studio UID allowlist",async()=>{
 const f=fixture();const approval=await f.api.service(f.req({action:"status"}));
 assert.equal(evaluateLabBrowserAccess({approval,mode:"developer_evaluation",runnerReady:true}).enabled,true);
 for(const input of [{approval:null},{approval:{enabled:true}},{mode:"off"},{runnerReady:false}])assert.equal(evaluateLabBrowserAccess({approval,mode:"developer_evaluation",runnerReady:true,...input}).enabled,false);
 await assert.rejects(f.api.service(f.req({action:"status"},"teacher")),e=>e.code==="permission-denied");
 const source=readFileSync(new URL("../js/core/platform-runtime-lab.mjs",import.meta.url),"utf8");assert.doesNotMatch(source,/evaluateBrowserJavaAccess/);assert.match(source,/approval=\(await api\(\{action:"status"\}\)\)\.data/);
});

import {browserFixtureVerdict} from "../js/core/platform-runtime-lab-policy.mjs";
test("browser test outcomes require matching output or an actual compiler failure",()=>{
 assert.equal(browserFixtureVerdict(displayedFixtures.hello,{code:0,compileFailed:false},"42\n"),"PASS");
 assert.equal(browserFixtureVerdict(displayedFixtures.scanner,{code:0,compileFailed:false},"24\n"),"CHECK");
 assert.equal(browserFixtureVerdict(displayedFixtures.multifile,{code:1,compileFailed:false},"42"),"FAIL");
 assert.equal(browserFixtureVerdict(displayedFixtures.compile_error,{code:1,compileFailed:true},"syntax error"),"PASS");
 assert.equal(browserFixtureVerdict(displayedFixtures.compile_error,{code:null,compileFailed:true},""),"FAIL");
});
