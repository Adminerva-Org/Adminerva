/** Same-provider fallback for browser transport failures. Never executes code
 * on Firebase, accepts arbitrary upstream URLs, or persists source/output. */
"use strict";
const BASE="https://ce.judge0.com";
const FIELDS="stdout,stderr,compile_output,message,status,time,memory,exit_code";
const LANGUAGES=new Set([62,71,51,54,64,89,90]);
const MAX_BYTES=2*1024*1024;
const MAX_RESULT_BYTES=8*1024*1024;
class CompilerRelayError extends Error{
  constructor(code,message){super(message);this.code=code;}
}
const invalid=()=>new CompilerRelayError("invalid-argument","This compiler project is not supported by the fallback transport.");
function compilerPayload(input){
  if(!input||typeof input!=="object"||Array.isArray(input))throw invalid();
  const allowed=new Set(["language_id","source_code","additional_files","stdin","cpu_time_limit","wall_time_limit"]);
  if(Object.keys(input).some(key=>!allowed.has(key))||!LANGUAGES.has(input.language_id)||
     typeof input.stdin!=="string")throw invalid();
  const desktop=input.cpu_time_limit===10&&input.wall_time_limit===20&&input.language_id===89;
  if(!desktop&&(input.cpu_time_limit!==5||input.wall_time_limit!==10))throw invalid();
  if(input.language_id===89){
    if(typeof input.additional_files!=="string"||!input.additional_files.length||
       !/^[A-Za-z0-9+/]+={0,2}$/.test(input.additional_files)||
       input.additional_files.length%4!==0||Object.hasOwn(input,"source_code"))throw invalid();
  }else if(typeof input.source_code!=="string"||Object.hasOwn(input,"additional_files"))throw invalid();
  if(Buffer.byteLength(JSON.stringify(input))>MAX_BYTES)throw new CompilerRelayError("resource-exhausted","This project is too large for fallback execution. Your source is unchanged.");
  return {...input};
}
const unavailable=()=>new CompilerRelayError("unavailable","The compiler is temporarily unreachable. Your project has not been changed. Retry Run shortly.");
async function runCompiler(input,{fetchImpl=fetch,signal=AbortSignal.timeout(38000),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  const payload=compilerPayload(input);
  async function request(path,options={}){
    let response;
    try{response=await fetchImpl(BASE+path,{...options,signal,redirect:"error"});}
    catch{throw unavailable();}
    if(response.status===429)throw new CompilerRelayError("resource-exhausted","Compiler is busy. Retry Run shortly.");
    if(!response.ok)throw unavailable();
    try{
      const text=await response.text();
      if(Buffer.byteLength(text)>MAX_RESULT_BYTES)throw unavailable();
      return JSON.parse(text);
    }catch{throw unavailable();}
  }
  // Submit exactly once. A transport failure is ambiguous; never replay it automatically.
  const first=await request("/submissions?base64_encoded=false&wait=false",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)
  });
  if(typeof first?.token!=="string"||!/^[a-zA-Z0-9-]{1,100}$/.test(first.token))throw unavailable();
  const token=encodeURIComponent(first.token);
  for(let attempt=0;attempt<40;attempt++){
    if(signal.aborted)throw unavailable();
    await sleep(900);
    if(signal.aborted)throw unavailable();
    const result=await request("/submissions/"+token+"?base64_encoded=false&fields="+FIELDS);
    const id=result?.status?.id;
    if(!Number.isInteger(id)||id<1)throw unavailable();
    if(id<=2)continue;
    // Only fields already used by Studio; the upstream submission token stays server-side.
    const clean={status:{id,description:String(result.status.description||"")}};
    for(const key of ["stdout","stderr","compile_output","message","time","memory","exit_code"]){
      const value=result[key];
      if(value==null||typeof value==="string"||typeof value==="number")clean[key]=value??null;
    }
    return clean;
  }
  throw unavailable();
}
module.exports={compilerPayload,runCompiler,CompilerRelayError};
