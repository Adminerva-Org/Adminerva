const test=require("node:test");
const assert=require("node:assert/strict");
const {compilerPayload,runCompiler}=require("../studio-compiler-relay.js");
const input={language_id:62,source_code:"class Main {}",stdin:"",cpu_time_limit:5,wall_time_limit:10};
test("rejects arbitrary upstream options, invalid languages and oversized payloads",()=>{
  for(const extra of [{enable_network:true},{callback_url:"https://example.com"},{language_id:1},{source_code:"x".repeat(2100000)},{cpu_time_limit:20}]){
    assert.throws(()=>compilerPayload({...input,...extra}));
  }
  assert.deepEqual(compilerPayload(input),input);
  assert.equal(compilerPayload({language_id:89,additional_files:"UEsDBA==",stdin:"",cpu_time_limit:10,wall_time_limit:20}).language_id,89);
});
test("submits once, polls exact provider and strips token from actual completed result",async()=>{
  const seen=[];
  const replies=[{token:"run-1"},{status:{id:2,description:"Processing"}},{status:{id:3,description:"Accepted"},stdout:"ok",stderr:null,token:"run-1",other:"private"}];
  const result=await runCompiler(input,{sleep:async()=>{},fetchImpl:async(url,options)=>{
    seen.push({url,method:options.method,redirect:options.redirect});
    return {ok:true,text:async()=>JSON.stringify(replies.shift())};
  }});
  assert.equal(seen.filter(x=>x.method==="POST").length,1);
  assert.equal(seen.length,3);
  assert.ok(seen.every(x=>x.url.startsWith("https://ce.judge0.com/submissions")&&x.redirect==="error"));
  assert.equal(result.stdout,"ok");assert.equal(result.status.id,3);
  assert.equal(Object.hasOwn(result,"token"),false);assert.equal(Object.hasOwn(result,"other"),false);
});
test("ambiguous transport failures do not replay the submission",async()=>{
  let count=0;
  await assert.rejects(runCompiler(input,{sleep:async()=>{},fetchImpl:async()=>{count++;throw Error("connection dropped");}}),{code:"unavailable"});
  assert.equal(count,1);
});
test("rejects malformed upstream token before polling",async()=>{
  let count=0;
  await assert.rejects(runCompiler(input,{sleep:async()=>{},fetchImpl:async()=>{count++;return {ok:true,text:async()=>JSON.stringify({token:"../../private"})};}}),{code:"unavailable"});
  assert.equal(count,1);
});
test("compiler failures remain real compiler results",async()=>{
  const replies=[{token:"run-2"},{status:{id:6,description:"Compilation Error"},compile_output:"Syntax error"}];
  const result=await runCompiler(input,{sleep:async()=>{},fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify(replies.shift())})});
  assert.equal(result.status.id,6);assert.equal(result.compile_output,"Syntax error");
});
