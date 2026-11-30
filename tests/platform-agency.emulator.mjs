// Actual Firestore transaction tests. Never use production credentials or hosts.
import test,{before,after,beforeEach} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore,FieldValue} from "firebase-admin/firestore";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {readFileSync} from "node:fs";
import agency from "../functions/platform-agency.js";
let app,db,env,service,workerService,clock;
import workerModule from "../functions/platform-agency-worker.js";
const auth={uid:"agency-platform",token:{email_verified:true,email:"platform@example.test"}};
const call=data=>service({auth,data});
before(async()=>{
 assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(?:127\.0\.0\.1|localhost):\d+$/);
 const projectId="demo-adminerva-security";
 env=await initializeTestEnvironment({projectId,firestore:{rules:readFileSync("firestore.rules","utf8")}});
 app=initializeApp({projectId},"agency-test");db=getFirestore(app);service=agency.createPlatformAgency({db,FieldValue,now:()=>clock});workerService=workerModule.createPlatformAgencyWorker({db,FieldValue,now:()=>clock,resolveUser:async uid=>({uid,email:"platform@example.test",emailVerified:true,disabled:false})});
});
after(async()=>{await env?.cleanup();if(app)await deleteApp(app);});
beforeEach(async()=>{clock=Date.now();await env.clearFirestore();await db.doc("platform_admins/"+auth.uid).set({role:"platform_admin",status:"active"});});
const create=async(fileScopes,dependencies=[])=>{const id=randomUUID();await call({action:"create",id,title:"Isolated task",brief:"Public source changes",role:"engineer",priority:"normal",sanitized:true,fileScopes,dependencies});return id;};
const handoff=(id,expectedRevision=1)=>call({action:"handoff",id,expectedRevision,provider:"codex",sanitized:true});
const record=(id,expectedRevision=2)=>call({action:"import",id,expectedRevision,handoffRevision:expectedRevision,sanitized:true,summary:"Public branch draft",checks:"Not run"});
const taskRef=id=>db.doc("platform_agency/headquarters/tasks/"+id);
test("real transaction blocks overlapping concurrent handoffs, allows distinct scopes and caps open reservations",async()=>{
 const [a,b,c,d]=await Promise.all([create(["functions"]),create(["functions/index.js"]),create(["css"]),create(["docs"])]);
 const race=await Promise.allSettled([handoff(a),handoff(b)]);assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(race.find(x=>x.status==="rejected").reason.code,"failed-precondition");
 await handoff(c);await assert.rejects(handoff(d),{code:"resource-exhausted"});
 assert.equal((await call({action:"list"})).openHandoffs,2);
 const held=race[0].status==="fulfilled"?a:b;
 await assert.rejects(call({action:"cancel",id:held,expectedRevision:2}),{code:"invalid-argument"});
 await call({action:"block",id:held,expectedRevision:2,reason:"quota",externalStopped:true});
 await handoff(d);assert.equal((await call({action:"list"})).openHandoffs,2);
 assert.equal((await taskRef(held).get()).data().status,"blocked");
});
test("dependency approval, pause and stale decisions are enforced and history is preserved",async()=>{
 const parent=await create(["functions"]),child=await create(["css"],[parent]);
 await assert.rejects(handoff(child),{code:"failed-precondition"});
 await handoff(parent);await record(parent);
 await assert.rejects(handoff(child),{code:"failed-precondition"});
 await assert.rejects(call({action:"approve",id:parent,expectedRevision:2}),{code:"failed-precondition"});
 await call({action:"approve",id:parent,expectedRevision:3});
 await call({action:"set_pause",paused:true,expectedRevision:0});
 await assert.rejects(handoff(child),{code:"failed-precondition"});
 await assert.rejects(call({action:"set_pause",paused:false,expectedRevision:0}),{code:"failed-precondition"});
 await call({action:"set_pause",paused:false,expectedRevision:1});await handoff(child);
 const history=await call({action:"history",id:parent});assert.deepEqual(history.revisions.map(x=>x.revision),[4,3,2,1]);
 assert.equal(history.revisions[0].decision.outputRevision,3);
 assert.equal((await db.collection("platform_audit").get()).size,8);
 await db.doc("platform_admins/"+auth.uid).update({status:"retired"});await assert.rejects(call({action:"list"}),{code:"permission-denied"});
});

const readyReceipt={outcome:"ready",headSha:"a".repeat(40),cachedMainSha:"b".repeat(40),clean:true,onMain:false,elapsedMs:15};
const workerCall=data=>workerService({data});
test("worker pairing is task scoped, single claim, idempotent receipt and never approves a task",async()=>{
 const id=await create(["functions"]);await handoff(id);
 const pair=await call({action:"worker_pair",id,expectedRevision:2});
 assert.match(pair.credential,/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/);
 const grant=(await taskRef(id).collection("worker_grants").doc("current").get()).data();
 assert.equal(grant.hash.length,64);assert.ok(!JSON.stringify(grant).includes(pair.credential));
 assert.ok(!JSON.stringify(await call({action:"list"})).includes(pair.credential));assert.ok(!JSON.stringify(await call({action:"history",id})).includes(grant.hash));
 await assert.rejects(workerCall({action:"claim",credential:pair.credential.slice(0,-1)+(pair.credential.endsWith("a")?"b":"a")}),{code:"permission-denied"});
 await assert.rejects(call({action:"import",id,expectedRevision:3,handoffRevision:2,sanitized:true,summary:"Draft",checks:"Not run"}),{code:"failed-precondition"});
 const race=await Promise.allSettled([workerCall({action:"claim",credential:pair.credential}),workerCall({action:"claim",credential:pair.credential})]);assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
 await assert.rejects(workerCall({action:"complete",credential:pair.credential,receipt:{...readyReceipt,source:"forbidden"}}),{code:"invalid-argument"});
 const result=await workerCall({action:"complete",credential:pair.credential,receipt:readyReceipt});assert.equal(result.state,"completed");
 const replay=await workerCall({action:"complete",credential:pair.credential,receipt:readyReceipt});assert.equal(replay.replayed,true);assert.equal(replay.revision,result.revision);
 const current=(await taskRef(id).get()).data();assert.equal(current.status,"handed_off");assert.equal(current.output,null);assert.equal(current.worker.receipt.outcome,"ready");
 assert.equal((await call({action:"history",id})).revisions.filter(x=>x.action==="worker_complete").length,1);
});
test("pause, expiry, revocation and issuing-account authority invalidate worker operations",async()=>{
 const id=await create(["css"]);await handoff(id);let pair=await call({action:"worker_pair",id,expectedRevision:2});
 await call({action:"set_pause",paused:true,expectedRevision:0});await assert.rejects(workerCall({action:"claim",credential:pair.credential}),{code:"failed-precondition"});
 await call({action:"set_pause",paused:false,expectedRevision:1});
 clock+=6*60000;await assert.rejects(workerCall({action:"claim",credential:pair.credential}),{code:"permission-denied"});
 pair=await call({action:"worker_pair",id,expectedRevision:3});await workerCall({action:"claim",credential:pair.credential});
 await call({action:"worker_revoke",id,expectedRevision:5});await assert.rejects(workerCall({action:"complete",credential:pair.credential,receipt:readyReceipt}),{code:"permission-denied"});
 pair=await call({action:"worker_pair",id,expectedRevision:6});await db.doc("platform_admins/"+auth.uid).update({status:"retired"});await assert.rejects(workerCall({action:"claim",credential:pair.credential}),{code:"permission-denied"});
});

test("workspace grant requires same-handoff ready preflight, pins base and cannot submit arbitrary data",async()=>{
 const id=await create(["css"]);await handoff(id);
 await assert.rejects(call({action:"worker_pair",id,expectedRevision:2,kind:"workspace_prepare"}),{code:"failed-precondition"});
 let pair=await call({action:"worker_pair",id,expectedRevision:2});
 await workerCall({action:"claim",credential:pair.credential});
 await workerCall({action:"complete",credential:pair.credential,receipt:readyReceipt});
 pair=await call({action:"worker_pair",id,expectedRevision:5,kind:"workspace_prepare"});
 const claim=await workerCall({action:"claim",credential:pair.credential});assert.equal(claim.kind,"workspace_prepare");assert.equal(claim.baseSha,readyReceipt.cachedMainSha);
 await assert.rejects(workerCall({action:"complete",credential:pair.credential,receipt:{outcome:"prepared",baseSha:"c".repeat(40),elapsedMs:10}}),{code:"invalid-argument"});
 const receipt={outcome:"prepared",baseSha:claim.baseSha,elapsedMs:10};
 await workerCall({action:"complete",credential:pair.credential,receipt});
 assert.equal((await taskRef(id).get()).data().status,"handed_off");
});

test("supervised review requires sanitized explicit plan-only prompt, start permission and exact receipt; releases reservation only on completion",async()=>{
 const id=await create(["css"]);await handoff(id);
 const base={action:"worker_pair",id,expectedRevision:2,kind:"plan_review",prompt:"Review this public synthetic example.",sanitized:true,planOnly:true};
 await assert.rejects(call({...base,planOnly:false}),{code:"invalid-argument"});
 const pair=await call(base);await assert.rejects(workerCall({action:"claim",credential:pair.credential}),{code:"failed-precondition"});const claim=await workerCall({action:"claim",credential:pair.credential,expectedKind:"plan_review"});
 assert.equal(claim.prompt,base.prompt);assert.equal(claim.kind,"plan_review");
 const receipt={outcome:"completed",promptHash:claim.promptHash,model:claim.model,responseId:"resp_fixture",summary:"Proposal only",inputTokens:3,outputTokens:4,totalTokens:7,elapsedMs:15};
 await assert.rejects(workerCall({action:"complete",credential:pair.credential,receipt}),{code:"failed-precondition"});
 await call({action:"set_pause",paused:true,expectedRevision:0});
 await assert.rejects(workerCall({action:"start_review",credential:pair.credential,promptHash:claim.promptHash}),{code:"failed-precondition"});
 await call({action:"set_pause",paused:false,expectedRevision:1});
 await assert.rejects(workerCall({action:"start_review",credential:pair.credential,promptHash:"a".repeat(64)}),{code:"failed-precondition"});
 await workerCall({action:"start_review",credential:pair.credential,promptHash:claim.promptHash});
 await assert.rejects(workerCall({action:"start_review",credential:pair.credential,promptHash:claim.promptHash}),{code:"failed-precondition"});
 await assert.rejects(call({action:"worker_revoke",id,expectedRevision:5}),{code:"failed-precondition"});
 await workerCall({action:"complete",credential:pair.credential,receipt});
 assert.equal((await taskRef(id).get()).data().status,"review");
 assert.equal((await call({action:"list"})).openHandoffs,0);
 assert.equal((await workerCall({action:"complete",credential:pair.credential,receipt})).replayed,true);
 const row=(await taskRef(id).get()).data();assert.equal(row.output.summary,"Proposal only");assert.equal(row.output.totalTokens,7);assert.equal(row.decision,null);
 await call({action:"approve",id,expectedRevision:row.revision});assert.equal((await taskRef(id).get()).data().status,"approved");
});

test("a started failed review retains reservation and needs explicit external stop confirmation before replacement",async()=>{
 const id=await create(["css"]);await handoff(id);
 const base={action:"worker_pair",id,kind:"plan_review",prompt:"Public review only",sanitized:true,planOnly:true};
 const pair=await call({...base,expectedRevision:2}),claim=await workerCall({action:"claim",credential:pair.credential,expectedKind:"plan_review"});
 await workerCall({action:"start_review",credential:pair.credential,promptHash:claim.promptHash});
 const receipt={outcome:"timeout",promptHash:claim.promptHash,model:claim.model,responseId:null,summary:null,inputTokens:null,outputTokens:null,totalTokens:null,elapsedMs:100};
 await workerCall({action:"complete",credential:pair.credential,receipt});
 assert.equal((await call({action:"list"})).openHandoffs,1);
 const task=(await taskRef(id).get()).data();assert.equal(task.status,"handed_off");assert.equal(task.output,null);
 await assert.rejects(call({...base,expectedRevision:task.revision}),{code:"failed-precondition"});
 await assert.rejects(call({action:"import",id,expectedRevision:task.revision,handoffRevision:2,sanitized:true,summary:"Manual replacement",checks:"Not run"}),{code:"failed-precondition"});
 await call({action:"block",id,expectedRevision:task.revision,reason:"other",externalStopped:true});
 assert.equal((await call({action:"list"})).openHandoffs,0);
});

test("objective creates six canonical queued tasks atomically, is idempotent and enforces prerequisites",async()=>{
 const id=randomUUID(),input={action:"create_objective",id,title:"Mission 001",brief:"Public operational audit",priority:"high",sanitized:true};
 await assert.rejects(service({auth:{uid:"school-only",token:{email_verified:true,email:"school@example.test"}},data:input}),{code:"permission-denied"});
 const [a,b]=await Promise.all([call(input),call(input)]);assert.deepEqual(a.taskIds,b.taskIds);assert.equal([a,b].filter(x=>x.replayed).length,1);
 const result=await call({action:"list"});assert.equal(result.tasks.length,6);assert.equal(result.openHandoffs,0);
 assert.ok(result.tasks.every(t=>t.status==="queued"&&t.objectiveId===id));
 assert.equal((await db.collection("platform_audit").get()).size,6);
 await assert.rejects(call({...input,brief:"Different objective"}),{code:"already-exists"});
 await assert.rejects(handoff(a.taskIds[1]),{code:"failed-precondition"});
 await handoff(id);await record(id);await call({action:"approve",id,expectedRevision:3});await handoff(a.taskIds[1]);
});

test("connected runner delivers one browser-approved task without exposing session secrets or reusing grants",async()=>{
 const id=await create(["css"]),pair=await call({action:"runner_pair",planOnly:true});
 assert.equal(pair.kind,"runner");assert.ok(!JSON.stringify(await call({action:"list"})).includes(pair.credential));
 await assert.rejects(call({action:"runner_queue",id,expectedRevision:1,prompt:"Public fixture",sanitized:true,planOnly:true}),{code:"failed-precondition"});
 assert.equal((await workerCall({action:"runner_poll",credential:pair.credential})).state,"idle");
 await call({action:"runner_queue",id,expectedRevision:1,prompt:"Public fixture",sanitized:true,planOnly:true});
 const race=await Promise.all([workerCall({action:"runner_poll",credential:pair.credential}),workerCall({action:"runner_poll",credential:pair.credential})]);
 assert.equal(race.filter(x=>x.state==="assignment").length,1);
 const grant=race.find(x=>x.state==="assignment"),claim=await workerCall({action:"claim",credential:grant.credential,expectedKind:"plan_review"});
 assert.equal(claim.prompt,"Public fixture");
 await call({action:"runner_stop"});await assert.rejects(workerCall({action:"start_review",credential:grant.credential,promptHash:claim.promptHash}),{code:"failed-precondition"});
 await assert.rejects(workerCall({action:"runner_poll",credential:pair.credential}),{code:"permission-denied"});
});

test("review activity is a bounded monotonic lease observation; never accepts arbitrary text or changes completion",async()=>{
 const id=await create(["docs"]);await handoff(id);
 const pair=await call({action:"worker_pair",id,expectedRevision:2,kind:"plan_review",prompt:"Public fixture",sanitized:true,planOnly:true});
 const claim=await workerCall({action:"claim",credential:pair.credential,expectedKind:"plan_review"});
 const progress={action:"review_progress",credential:pair.credential,promptHash:claim.promptHash,phase:"output_received"};
 await assert.rejects(workerCall(progress),{code:"failed-precondition"});
 await workerCall({action:"start_review",credential:pair.credential,promptHash:claim.promptHash});
 await assert.rejects(workerCall({...progress,body:"private raw stream"}),{code:"invalid-argument"});
 await assert.rejects(workerCall({...progress,phase:"thinking_about_student"}),{code:"invalid-argument"});
 const result=await workerCall(progress);
 assert.equal((await workerCall({...progress,phase:"response_open"})).replayed,true);
 const row=(await taskRef(id).get()).data();assert.equal(row.worker.phase,"output_received");assert.equal(row.revision,result.revision);assert.equal(row.output,null);assert.equal(row.status,"handed_off");
 clock+=180001;await assert.rejects(workerCall(progress),{code:"failed-precondition"});
});

test("mission wave dispatches approved ready assignments exactly once, sequentially, and preserves prerequisites",async()=>{
 const objectiveId=randomUUID(),created=await call({action:"create_objective",id:objectiveId,title:"Mission wave",brief:"Public fixture",priority:"high",sanitized:true});
 const [chief,sre,debug,security,engineering]=created.taskIds;
 await handoff(chief);await record(chief);await call({action:"approve",id:chief,expectedRevision:3});
 const pair=await call({action:"runner_pair",planOnly:true}),poll=()=>workerCall({action:"runner_poll",credential:pair.credential});
 await poll();
 const entry=(id,prompt="Public exact prompt")=>({id,revision:1,prompt,prerequisites:[{id:chief,revision:4}]});
 const base={action:"runner_wave",objectiveId,sanitized:true,planOnly:true,entries:[entry(sre),entry(debug),entry(security)]};
 await assert.rejects(call({...base,planOnly:false}),{code:"invalid-argument"});
 await assert.rejects(call({...base,entries:[entry(engineering)]}),{code:"failed-precondition"});
 await call(base);assert.equal((await call({action:"list"})).runner.pendingTaskIds.length,3);
 await assert.rejects(call(base),{code:"failed-precondition"});
 await call({action:"set_pause",paused:true,expectedRevision:0});assert.equal((await poll()).state,"paused");await call({action:"set_pause",paused:false,expectedRevision:1});
 const race=await Promise.all([poll(),poll()]);assert.equal(race.filter(x=>x.state==="assignment").length,1);
 const credential=race.find(x=>x.state==="assignment").credential,claim=await workerCall({action:"claim",credential,expectedKind:"plan_review"});
 assert.equal(claim.prompt,"Public exact prompt");
 await workerCall({action:"start_review",credential,promptHash:claim.promptHash});
 await workerCall({action:"complete",credential,receipt:{outcome:"completed",promptHash:claim.promptHash,model:claim.model,responseId:"resp_fixture",summary:"Proposal",inputTokens:1,outputTokens:1,totalTokens:2,elapsedMs:50}});
 assert.equal((await taskRef(sre).get()).data().status,"review");
 assert.equal((await taskRef(debug).get()).data().status,"queued");
 await poll();const second=await poll();assert.equal(second.state,"assignment");assert.ok(second.credential.startsWith(debug+"."));
 await call({action:"runner_wave_stop"});assert.deepEqual((await call({action:"list"})).runner.pendingTaskIds,[]);
 assert.equal((await taskRef(security).get()).data().status,"queued");
});
test("changed wave task stops pending dispatch without a new handoff",async()=>{
 const objectiveId=randomUUID(),created=await call({action:"create_objective",id:objectiveId,title:"Change fixture",brief:"Public fixture",priority:"high",sanitized:true});
 const pair=await call({action:"runner_pair",planOnly:true}),poll=()=>workerCall({action:"runner_poll",credential:pair.credential});await poll();
 await call({action:"runner_wave",objectiveId,sanitized:true,planOnly:true,entries:[{id:created.taskIds[0],revision:1,prompt:"Public prompt",prerequisites:[]}]});
 await call({action:"defer",id:objectiveId,expectedRevision:1});assert.equal((await poll()).state,"idle");
 const list=await call({action:"list"});assert.equal(list.runner.waveOutcome,"assignment_changed");assert.equal(list.openHandoffs,0);
});

test("failed wave receipt immediately suspends the session and clears only unstarted authorizations",async()=>{
 const objectiveId=randomUUID(),created=await call({action:"create_objective",id:objectiveId,title:"Quota fixture",brief:"Public fixture",priority:"high",sanitized:true});
 const [chief,sre,debug]=created.taskIds;
 await handoff(chief);await record(chief);await call({action:"approve",id:chief,expectedRevision:3});
 const pair=await call({action:"runner_pair",planOnly:true}),poll=()=>workerCall({action:"runner_poll",credential:pair.credential});
 await poll();
 await call({action:"runner_wave",objectiveId,sanitized:true,planOnly:true,entries:[sre,debug].map(id=>({id,revision:1,prompt:"Public fixture",prerequisites:[{id:chief,revision:4}]}))});
 const grant=await poll(),credential=grant.credential,claim=await workerCall({action:"claim",credential,expectedKind:"plan_review"});
 await workerCall({action:"start_review",credential,promptHash:claim.promptHash});
 const receipt={outcome:"quota_or_rate_limit",promptHash:claim.promptHash,model:claim.model,responseId:null,summary:null,inputTokens:null,outputTokens:null,totalTokens:null,elapsedMs:10};
 await workerCall({action:"complete",credential,receipt});
 const list=await call({action:"list"});assert.equal(list.runner.stopped,true);assert.equal(list.runner.waveOutcome,"attention");assert.deepEqual(list.runner.pendingTaskIds,[]);assert.equal(list.openHandoffs,1);
 assert.equal((await taskRef(debug).get()).data().status,"queued");assert.equal((await taskRef(sre).get()).data().worker.receipt.outcome,"quota_or_rate_limit");
 assert.equal((await workerCall({action:"complete",credential,receipt})).replayed,true);
 await assert.rejects(poll(),{code:"permission-denied"});
});

test("private VM pairing uses the same bounded runner authority and rejects mismatched runtime commands",async()=>{
 await assert.rejects(call({action:"runner_pair",planOnly:true,runtimeKind:"hosted_service"}),{code:"invalid-argument"});
 const pair=await call({action:"runner_pair",planOnly:true,runtimeKind:"private_vm"});
 assert.equal(pair.runtimeKind,"private_vm");
 await assert.rejects(workerCall({action:"runner_poll",credential:pair.credential}),{code:"permission-denied"});
 assert.equal((await workerCall({action:"runner_poll",credential:pair.credential,runtimeKind:"private_vm"})).state,"idle");
 const list=await call({action:"list"});assert.equal(list.runner.runtimeKind,"private_vm");assert.equal(list.runner.connected,true);
 assert.equal((await workerCall({action:"runner_disconnect",credential:pair.credential,runtimeKind:"private_vm"})).state,"stopped");
});

test("enrolled private VM is standby until browser activation, no recurring pairing, revocation stops starts",async()=>{
 const enrolled=await call({action:"vm_enroll",planOnly:true});
 assert.equal(enrolled.kind,"vm_enrollment");
 const poll=()=>workerCall({action:"runner_poll",credential:enrolled.credential,runtimeKind:"private_vm_service"});
 await assert.rejects(call({action:"vm_activate",planOnly:true}),{code:"failed-precondition"});
 assert.equal((await poll()).state,"standby");
 let list=await call({action:"list"});assert.equal(list.privateVm.online,true);assert.ok(!JSON.stringify(list).includes(enrolled.credential));
 await call({action:"vm_activate",planOnly:true});
 assert.equal((await poll()).state,"idle");
 const id=await create(["docs"]);await call({action:"runner_queue",id,expectedRevision:1,prompt:"Public fixture",sanitized:true,planOnly:true});
 const grant=await poll(),claim=await workerCall({action:"claim",credential:grant.credential,expectedKind:"plan_review"});
 await call({action:"vm_revoke"});
 await assert.rejects(workerCall({action:"start_review",credential:grant.credential,promptHash:claim.promptHash}),{code:"failed-precondition"});
 await assert.rejects(poll(),{code:"permission-denied"});
 list=await call({action:"list"});assert.equal(list.privateVm.enrolled,false);assert.equal(list.runner.stopped,true);
});
test("private VM can activate a new execution window after expiry without transferring provider credentials again",async()=>{
 const enrolled=await call({action:"vm_enroll",planOnly:true}),poll=()=>workerCall({action:"runner_poll",credential:enrolled.credential,runtimeKind:"private_vm_service"});
 await poll();await call({action:"vm_activate",planOnly:true});await poll();
 clock+=8*60*60*1000+1;assert.equal((await poll()).state,"standby");
 await call({action:"vm_activate",planOnly:true});assert.equal((await poll()).state,"idle");
 assert.equal((await call({action:"list"})).runner.runtimeKind,"private_vm_service");
});

test("stale private VM disconnect cannot stop a later activated execution window",async()=>{
 const enrolled=await call({action:"vm_enroll",planOnly:true}),request=(action,extra={})=>workerCall({action,credential:enrolled.credential,runtimeKind:"private_vm_service",...extra});
 await request("runner_poll");await call({action:"vm_activate",planOnly:true});const first=await request("runner_poll");assert.ok(first.sessionId);
 await call({action:"runner_stop"});await request("runner_poll");await call({action:"vm_activate",planOnly:true});const second=await request("runner_poll");assert.notEqual(first.sessionId,second.sessionId);
 assert.equal((await request("runner_disconnect",{expectedSessionId:first.sessionId})).state,"standby");
 assert.equal((await call({action:"list"})).runner.stopped,false);
 await request("runner_disconnect",{expectedSessionId:second.sessionId});assert.equal((await call({action:"list"})).runner.stopped,true);
});
