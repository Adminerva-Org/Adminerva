"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {transition,policy,createPlatformAgency}=require("../platform-agency.js");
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
