"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {transition,policy,createPlatformAgency,fileScopes,dependencies,overlaps,checkPrerequisites,checkConflicts,verifyRepoEvidence,verifyFileScope,objectiveTasks,readPublicContext}=require("../platform-agency.js");
const task={revision:1,status:"queued",role:"engineer",brief:"Public repo fix"};
test("manual handoff requires explicit sanitization, no paid execution",()=>{
 assert.equal(policy.additionalAiBudgetPhp,0);assert.equal(policy.automaticExecution,false);
 assert.throws(()=>transition(task,{action:"handoff",expectedRevision:1,provider:"codex"}),{code:"invalid-argument"});
 const t=transition(task,{action:"handoff",expectedRevision:1,provider:"codex",sanitized:true});
 assert.equal(t.status,"handed_off");assert.equal(t.handoffRevision,2);
});
test("exact handoff revision and decision revision, no fake verification",()=>{
 const t=transition(task,{action:"handoff",expectedRevision:1,provider:"gemini",sanitized:true});
 const input={action:"import",expectedRevision:2,handoffRevision:2,sanitized:true,summary:"Draft",checks:"Not run"};
 assert.throws(()=>transition(t,{...input,handoffRevision:1}),{code:"failed-precondition"});
 assert.throws(()=>transition(t,{...input,evidenceUrl:"https://evil.example"}),{code:"invalid-argument"});
 const r=transition(t,input);assert.equal(r.output.provenance,"operator_reported");
 assert.throws(()=>transition(r,{action:"approve",expectedRevision:2}),{code:"failed-precondition"});
 const a=transition(r,{action:"approve",expectedRevision:3});assert.equal(a.decision.outputRevision,3);assert.equal(a.status,"approved");
 assert.throws(()=>transition(a,{action:"handoff",expectedRevision:4,provider:"codex",sanitized:true}),{code:"failed-precondition"});
});
test("revision and recheck require instruction; delegation does not accept invalid role",()=>{
 const r={...task,status:"review",revision:3};
 assert.throws(()=>transition(r,{action:"revise",expectedRevision:3}),{code:"invalid-argument"});
 assert.equal(transition(r,{action:"recheck",expectedRevision:3,note:"Check permissions"}).status,"recheck_requested");
 assert.throws(()=>transition(task,{action:"delegate",expectedRevision:1,role:"student"}),{code:"invalid-argument"});
});
test("revision handoff retains previous output and request",()=>{
 const r={...task,status:"review",revision:3,output:{summary:"Prior result"}};
 const revised=transition(r,{action:"revise",expectedRevision:3,note:"Fix retry"});
 const h=transition(revised,{action:"handoff",expectedRevision:4,provider:"codex",sanitized:true});
 assert.equal(h.handoffContext.note,"Fix retry");assert.equal(h.handoffContext.previousOutput.summary,"Prior result");assert.equal(h.output,null);
});
test("non-platform identities cannot access service",async()=>{
 const db={collection:()=>({doc:()=>({collection:()=>({})})}),doc:()=>({get:async()=>({exists:false})})};
 const fn=createPlatformAgency({db,FieldValue:{}});
 await assert.rejects(fn({data:{action:"list"}}),{code:"unauthenticated"});
 await assert.rejects(fn({auth:{uid:"school-admin",token:{email_verified:true,email:"school@example.org"}},data:{action:"list"}}),{code:"permission-denied"});
});

test("immutable dependency and declared file scope validation",()=>{
 const id="c1234567-1234-4123-8123-123456789abc";
 assert.throws(()=>dependencies([id],id),{code:"invalid-argument"});
 assert.deepEqual(fileScopes(["Functions/index.js","functions/index.js"]),["functions/index.js"]);
 for(const p of ["../secret","/root",".git/config","functions/*"])assert.throws(()=>fileScopes([p]),{code:"invalid-argument"});
 assert.equal(overlaps(["functions"],["functions/index.js"]),true);assert.equal(overlaps(["functions"],["functions-old/index.js"]),false);assert.equal(overlaps([],["css"]),true);
 assert.throws(()=>checkPrerequisites([{exists:true,data:()=>({status:"review"})}]),{code:"failed-precondition"});
 checkPrerequisites([{exists:true,data:()=>({status:"approved"})}]);
 assert.throws(()=>checkConflicts({fileScopes:["functions"]},[{exists:true,data:()=>({status:"handed_off",fileScopes:["functions/index.js"]})}]),{code:"failed-precondition"});
 checkConflicts({fileScopes:["css"]},[{exists:true,data:()=>({status:"handed_off",fileScopes:["functions"]})}]);
});
test("cannot release an external handoff without an explicit stop confirmation",()=>{
 const h=transition(task,{action:"handoff",expectedRevision:1,provider:"antigravity",sanitized:true});
 assert.throws(()=>transition(h,{action:"cancel",expectedRevision:2}),{code:"invalid-argument"});
 assert.throws(()=>transition(h,{action:"block",expectedRevision:2,reason:"quota"}),{code:"invalid-argument"});
 const b=transition(h,{action:"block",expectedRevision:2,reason:"quota",externalStopped:true});
 assert.equal(b.status,"blocked");assert.equal(transition(b,{action:"unblock",expectedRevision:3}).status,"queued");
});

test("public GitHub evidence checks only exact metadata at fixed repository endpoints",async()=>{
 const sha="a".repeat(40),link="https://github.com/Adminerva-Org/Adminerva/pull/353";let called=0;
 const fetchImpl=async(url,options)=>{called++;assert.equal(url,"https://api.github.com/repos/Adminerva-Org/Adminerva/pulls/353");assert.equal(options.redirect,"error");assert.equal(options.headers.Authorization,undefined);return {ok:true,status:200,json:async()=>({number:353,head:{sha},base:{repo:{full_name:"Adminerva-Org/Adminerva"}},state:"open",merged:false,draft:true,body:"Untrusted content"})};};
 const verified=await verifyRepoEvidence(link,fetchImpl);assert.equal(verified.headSha,sha);assert.equal(verified.provenance,"github_public_metadata");assert.equal(verified.body,undefined);
 await assert.rejects(verifyRepoEvidence("https://example.test/redirect",fetchImpl),{code:"invalid-argument"});assert.equal(called,1);
 await assert.rejects(verifyRepoEvidence(link,async()=>({status:429,ok:false})),{code:"resource-exhausted"});
 const r={...task,status:"review",revision:3,output:{evidenceUrl:link}};
 assert.throws(()=>transition(r,{action:"verify_evidence",expectedRevision:3,githubObservation:verified}),{code:"failed-precondition"});
 const observed=transition(r,{action:"verify_evidence",expectedRevision:3},verified);
 assert.equal(observed.revision,4);assert.equal(observed.output.githubObservation.headSha,sha);
 assert.equal(transition(observed,{action:"approve",expectedRevision:4}).decision.observedGithubSha,sha);
});

test("scope comparison pins immutable refs, catches rename source and fails closed on truncated lists",async()=>{
 const base="a".repeat(40),head="b".repeat(40),g={kind:"pull",baseSha:base,headSha:head};
 const response=files=>async(url,opts)=>{assert.equal(url,"https://api.github.com/repos/Adminerva-Org/Adminerva/compare/"+base+"..."+head+"?per_page=1&page=1");assert.equal(opts.redirect,"error");return {ok:true,json:async()=>({base_commit:{sha:base},merge_base_commit:{sha:base},status:"ahead",files})};};
 const pass=await verifyFileScope(g,["css"],response([{filename:"css/new.css",status:"added"}]));assert.equal(pass.status,"within_declared_scope");
 const outside=await verifyFileScope(g,["css"],response([{filename:"css/new.css",previous_filename:"functions/old.js",status:"renamed"}]));assert.equal(outside.status,"outside_scope");assert.deepEqual(outside.outsidePaths,["functions/old.js"]);
 const truncated=await verifyFileScope(g,["css"],response(Array.from({length:300},(_,i)=>({filename:"css/"+i+".css",status:"modified"}))));assert.equal(truncated.status,"incomplete");
 const r={...task,status:"review",revision:3,output:{githubObservation:g,scopeObservation:outside}};
 assert.throws(()=>transition(r,{action:"approve",expectedRevision:3}),{code:"failed-precondition"});
 const verified=transition(r,{action:"verify_scope",expectedRevision:3},pass);
 assert.equal(transition(verified,{action:"approve",expectedRevision:4}).decision.scopeStatus,"within_declared_scope");
 await assert.rejects(verifyFileScope({kind:"commit",headSha:head},["css"],response([])),{code:"failed-precondition"});
});

test("a PR re-verification preserves same-revision findings and requires a new check when the revision changes",()=>{
 const base="a".repeat(40),head="b".repeat(40),g={kind:"pull",baseSha:base,headSha:head};
 const r={...task,status:"review",revision:3,fileScopes:["css"],output:{evidenceUrl:"https://github.com/Adminerva-Org/Adminerva/pull/353",githubObservation:g,scopeObservation:{baseSha:base,headSha:head,status:"outside_scope"}}};
 const same=transition(r,{action:"verify_evidence",expectedRevision:3},g);assert.equal(same.output.scopeObservation.status,"outside_scope");
 assert.throws(()=>transition(same,{action:"approve",expectedRevision:4}),{code:"failed-precondition"});
 const changed=transition(same,{action:"verify_evidence",expectedRevision:4},{...g,headSha:"c".repeat(40)});assert.equal(changed.output.scopeObservation,null);
 assert.throws(()=>transition(changed,{action:"approve",expectedRevision:5}),{code:"failed-precondition"});
});

test("objective template has six stable distinct tasks, ordered prerequisites and no execution",()=>{
 const id="a1234567-1234-4123-8123-123456789abc",input={title:"Initial audit",brief:"Evaluate the School OS",priority:"high",sanitized:true};
 const rows=objectiveTasks(input,id);assert.equal(rows.length,6);assert.equal(rows[0].id,id);
 assert.equal(new Set(rows.map(x=>x.id)).size,6);
 assert.deepEqual(rows,objectiveTasks(input,id));
 assert.ok(rows.every((row,i)=>row.task.dependencies.every(dep=>rows.slice(0,i).some(x=>x.id===dep))));
 assert.ok(rows.every(row=>row.task.fileScopes.length===0&&row.task.brief.length<=3000&&row.task.title.length<=120));
 assert.throws(()=>objectiveTasks({...input,sanitized:false},id),{code:"invalid-argument"});
 assert.throws(()=>objectiveTasks({...input,brief:"private\u0000"},id),{code:"invalid-argument"});
});

test("review context uses only fixed public endpoints, pins main and returns bounded excerpts",async()=>{
 const sha="a".repeat(40),calls=[];
 const data=await readPublicContext(async(url,opts)=>{
  calls.push(url);assert.equal(opts.redirect,"error");
  if(url.endsWith("/branches/main"))return new Response(JSON.stringify({commit:{sha}}));
  if(url.includes("raw.githubusercontent.com")){assert.ok(url.includes(sha));return new Response("# Adminerva School OS — Master Development Plan\n### Priority 1 — SIS\n## 12. Immediate next actions\n- Verify grade integrity\n");}
  if(url.includes("/pulls?"))return new Response(JSON.stringify([{number:21,title:"Public task",draft:true,body:"DO NOT EXPORT"}]));
  throw Error("Unexpected endpoint");
 });
 assert.equal(calls.length,3);assert.equal(data.mainSha,sha);assert.match(data.excerpt,/grade integrity/);assert.deepEqual(data.openPRs,["#21 [draft] Public task"]);assert.ok(!JSON.stringify(data).includes("DO NOT EXPORT"));
});
