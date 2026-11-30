// Browser fixture using actual Agency HTML/CSS/module; fake auth and callable
// responses are test-only and cannot reach Firebase or AI providers.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {resolve,extname,sep} from "node:path";
import {chromium} from "playwright";
import agency from "../functions/platform-agency.js";
const root=resolve(".");
const source=(await readFile("agency-headquarters.html","utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace('class="hidden"','').replace("</body>",'<script type="module" src="/js/core/agency-headquarters.mjs"></script></body>');
const roles=agency.ROLES,policy=agency.policy;
const providers=[{id:"codex",label:"ChatGPT / Codex",url:"https://chatgpt.com/codex",guide:"https://help.openai.com/"},{id:"gemini",label:"Gemini",url:"https://gemini.google.com/",guide:"https://ai.google.dev/"},{id:"antigravity",label:"Google Antigravity",url:"https://antigravity.google/",guide:"https://antigravity.google/docs/plans"}];
const task={id:"c1234567-1234-4123-8123-123456789abc",title:"Fixture: review isolated change",brief:"Fixture only, not a real task.",role:"engineer",priority:"high",revision:3,status:"review",fileScopes:["functions/platform-agency.js"],dependencies:[],output:{summary:"## Fixture deliverable\n**Verified fixture**\n| Item | State |\n|---|---|\n| A | Ready |\n<script>never execute</script>",checks:"Fixture only",evidenceUrl:"",provenance:"operator_reported"}};
const prepared={id:"a1234567-1234-4123-8123-123456789abc",title:"Fixture: prepared preflight",brief:"Fixture only, not real work.",role:"engineer",priority:"normal",revision:2,handoffRevision:2,status:"handed_off",provider:"codex",fileScopes:["css"],dependencies:[]};
const queued={id:"b1234567-1234-4123-8123-123456789abc",title:"Fixture: queued review",brief:"Public fixture.",role:"engineer",priority:"normal",revision:1,status:"queued",fileScopes:["docs"],dependencies:[]};
const active={id:"d1234567-1234-4123-8123-123456789abc",title:"Fixture: reliability review",brief:"Public fixture.",role:"sre",priority:"normal",revision:5,status:"handed_off",handoffRevision:2,provider:"codex",fileScopes:["docs"],dependencies:[],worker:{kind:"plan_review",state:"claimed",runDeadline:Date.now()+180000,reviewStartedAt:Date.now(),phase:"output_received",phaseAt:Date.now()}};
const response={roles,providers,policy,paused:false,controlRevision:0,openHandoffs:2,tasks:[task,prepared,queued,active],nextCursor:null};
const fixture="export const app={}; export const auth={currentUser:{uid:'fixture',emailVerified:true}};";
const callable="export const getFunctions=()=>({});let snapshot="+JSON.stringify(response)+";export const httpsCallable=()=>async data=>{if(data.action==='list')return {data:snapshot};if(data.action==='review_context')return {data:{mainSha:'a'.repeat(40),planUrl:'https://github.com/Adminerva-Org/Adminerva/blob/main/docs/adminerva-school-os-master-plan.md',excerpt:'Fixture master plan excerpt',openPRs:['#21 [draft] Public task'],limitations:'Fixture only'}};if(data.action==='runner_pair'){snapshot.runner={connected:true,expiresAt:Date.now()+28800000,taskId:null};return {data:{credential:'test-fixture-not-a-real-credential',kind:'runner',expiresAt:snapshot.runner.expiresAt}};}if(data.action==='runner_queue'){if(!data.prompt.includes('Fixture master plan excerpt')||!data.sanitized||!data.planOnly)throw Error('Missing approval or context');snapshot.tasks=snapshot.tasks.map(t=>t.id===data.id?{...t,status:'handed_off',revision:2,worker:{state:'paired',kind:'plan_review',expiresAt:Date.now()+300000}}:t);snapshot.runner.taskId=data.id;return {data:{id:data.id}};}if(data.action==='set_pause'){snapshot={...snapshot,paused:data.paused,controlRevision:snapshot.controlRevision+1};return {data:{}};}if(data.action==='approve'){snapshot.tasks=snapshot.tasks.map(t=>t.id===data.id?{...t,status:'approved',revision:4}:t);return {data:{id:data.id}};}if(data.action==='worker_pair'){snapshot.tasks=snapshot.tasks.map(t=>t.id===data.id?{...t,revision:t.revision+1,worker:{state:'paired',kind:data.kind||'git_preflight',expiresAt:Date.now()+300000}}:t);return {data:{id:data.id,credential:'test-fixture-not-a-real-credential',kind:data.kind||'git_preflight',expiresAt:Date.now()+300000}};}if(data.action==='worker_revoke'){snapshot.tasks=snapshot.tasks.map(t=>t.id===data.id?{...t,revision:t.revision+1,worker:{state:'revoked',kind:t.worker.kind}}:t);return {data:{id:data.id}};}throw Error('Unexpected fixture action');};";
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,"http://localhost").pathname;
 if(path==="/"){res.writeHead(200,{"Content-Type":"text/html"});res.end(source);return;}
 if(path==="/js/core/firebase-core.js"){res.writeHead(200,{"Content-Type":"text/javascript"});res.end(fixture);return;}
 const file=resolve(root,path.replace(/^\/+/,""));if(!file.startsWith(root+sep)){res.writeHead(403);res.end();return;}
 try{res.writeHead(200,{"Content-Type":({".js":"text/javascript",".mjs":"text/javascript",".css":"text/css"}[extname(file)]||"application/octet-stream")});res.end(await readFile(file));}catch{res.writeHead(404);res.end();}
});
await new Promise(done=>server.listen(0,"127.0.0.1",done));
const browser=await chromium.launch({headless:true,args:["--disable-dev-shm-usage"]});
const origin="http://127.0.0.1:"+server.address().port;
try{
 for(const [width,height] of [[1600,900],[1024,768],[768,1024],[430,900],[320,740],[740,360]]){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  await page.route("https://www.gstatic.com/firebasejs/**",route=>route.fulfill({contentType:"text/javascript",headers:{"Access-Control-Allow-Origin":"*"},body:route.request().url().includes("firebase-auth")?"export const onAuthStateChanged=(auth,cb)=>queueMicrotask(()=>cb(auth.currentUser));":callable}));
  await page.goto(origin+"/");await page.locator(".ah-station").first().waitFor();
  assert.equal(await page.locator(".ah-station").count(),6);
  const animated=page.locator(".ah-station[data-work=active]");assert.equal(await animated.count(),1);assert.match(await animated.textContent(),/Receiving output/);assert.equal(await animated.locator(".ah-arm").evaluate(n=>getComputedStyle(n).animationName),"none");await page.emulateMedia({reducedMotion:"no-preference"});assert.equal(await animated.locator(".ah-arm").evaluate(n=>getComputedStyle(n).animationName),"ah-type");await page.emulateMedia({reducedMotion:"reduce"});
  const assertWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+3),"Horizontal overflow at "+width);
  await assertWidth();
  if(width>900){const ratio=await page.locator(".ah-office-panel").evaluate(n=>n.getBoundingClientRect().width/n.parentElement.getBoundingClientRect().width);assert.ok(ratio>.60&&ratio<.67,"Office ratio "+ratio);}
  await page.getByRole("button",{name:"Compact view"}).click();assert.equal(await page.locator(".ah-office.compact").count(),1);
  await page.getByRole("button",{name:"Pixel office"}).click();
  await page.getByRole("button",{name:"Pause handoffs"}).click();await page.getByRole("button",{name:"Resume handoffs"}).waitFor();
  await page.getByRole("button",{name:"Resume handoffs"}).click();await page.getByRole("button",{name:"Pause handoffs"}).waitFor();
  await page.locator(".ah-office").getByRole("button",{name:/Software Engineer/}).click();await page.locator("#ah-tasks").getByRole("button",{name:/Fixture: review isolated change/}).click();
  await assertWidth();assert.equal(await page.locator(".ah-deliverable table").count(),1);assert.equal(await page.locator(".ah-deliverable script").count(),0);assert.equal(await page.locator(".ah-station[data-work=review]").count(),1);await page.getByRole("button",{name:"Approve output"}).click();await page.getByText("Approve only this recorded output revision.",{exact:false}).waitFor();await assertWidth();
  await page.getByRole("button",{name:"Confirm",exact:true}).click();await page.getByText("approved · revision 4",{exact:false}).waitFor();await assertWidth();
  await page.getByRole("button",{name:"New task"}).click();await page.getByText("Repository paths (one per line",{exact:false}).waitFor();await assertWidth();await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await page.getByRole("button",{name:"New objective"}).click();await page.getByLabel("Objective title",{exact:true}).fill("Fixture objective");await page.getByLabel("Objective",{exact:true}).fill("Review only public fixture context.");await page.getByText("Creates six linked read-only assignments:",{exact:false}).waitFor();await assertWidth();await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await page.locator("#ah-tasks").getByRole("button",{name:/Fixture: prepared preflight/}).click();
  await page.getByText("More actions",{exact:true}).click();await page.getByRole("button",{name:"Pair local preflight"}).click();await page.getByRole("button",{name:"Confirm",exact:true}).click();
  await page.locator("#ah-worker-dialog").waitFor();assert.equal(await page.locator("#ah-worker-credential").inputValue(),"test-fixture-not-a-real-credential");await assertWidth();
  await page.locator("#ah-worker-close").click();await page.waitForFunction(()=>document.getElementById("ah-worker-credential").value==="");
  if(!await page.locator(".ah-advanced").evaluate(n=>n.open))await page.getByText("More actions",{exact:true}).click();await page.getByRole("button",{name:"Revoke worker credential"}).click();await page.getByRole("button",{name:"Confirm",exact:true}).click();await page.getByRole("button",{name:"Run ChatGPT review"}).waitFor();await assertWidth();
  await page.getByRole("button",{name:"Run ChatGPT review"}).click();
  await page.getByLabel("Exact prompt to ChatGPT",{exact:false}).waitFor();assert.match(await page.locator('textarea[name="prompt"]').inputValue(),/no repository, tools or live system access/);await assertWidth();
  await page.locator('input[name="sanitized"]').check();await page.locator('input[name="planOnly"]').check();await page.getByRole("button",{name:"Confirm",exact:true}).click();
  await page.locator("#ah-worker-dialog").waitFor();assert.match(await page.locator("#ah-worker-command").textContent(),/--task owner --confirm-plan-only/);await assertWidth();await page.locator("#ah-worker-close").click();await page.waitForFunction(()=>document.getElementById("ah-worker-credential").value==="");
  assert.equal(await page.getByRole("button",{name:"Copy task handoff"}).count(),0);
  await page.getByRole("button",{name:"Connect worker"}).click();await page.locator('input[name="planOnly"]').check();await page.getByRole("button",{name:"Confirm",exact:true}).click();await page.locator("#ah-worker-dialog").waitFor();assert.match(await page.locator("#ah-worker-command").textContent(),/--session owner/);await page.locator("#ah-worker-close").click();
  await page.locator("#ah-tasks").getByRole("button",{name:/Fixture: queued review/}).click();await page.getByRole("button",{name:"Run ChatGPT review"}).click();await page.getByText("Public plan and PR excerpts loaded.",{exact:false}).waitFor();assert.match(await page.locator('textarea[name="prompt"]').inputValue(),/Fixture master plan excerpt/);await assertWidth();await page.locator('input[name="sanitized"]').check();await page.locator('input[name="planOnly"]').check();await page.getByRole("button",{name:"Confirm",exact:true}).click();await page.getByText("handoff prepared · revision 2",{exact:false}).waitFor();assert.equal(await page.locator("#ah-worker-dialog").isVisible(),false);
  if(width===320||width===1600)await page.screenshot({path:"/tmp/adminerva-agency-"+width+".png",fullPage:true});
  console.log("Agency fixture viewport passed",width,height);await page.close();
 }
}finally{await browser.close();await new Promise(done=>server.close(done));}
