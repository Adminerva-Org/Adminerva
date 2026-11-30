// First live inference pilot: one fixed, synthetic read-only review.
// No tools, files, repository context, external commands, paid fallback or retry.
const ENDPOINT="https://api.openai.com/v1/responses";
export const PILOT_MODEL="gpt-6.2-sol";
export const PILOT_PROMPT="Review this synthetic JavaScript snippet (not production code): function average(xs) { return xs.reduce((a,b)=>a+b,0)/xs.length; } Identify the empty-array edge case and suggest one explicit behavior and two tests. Answer in no more than 80 words. Do not run any tools.";
const MAX_STREAM=1024*1024,MAX_TEXT=8000;
const error=code=>Object.assign(new Error(code),{code});
const classify=(code,status)=>status===429||["rate_limit_exceeded","insufficient_quota","usage_limit_reached","quota_exceeded"].includes(code)?"quota_or_rate_limit":status===401||status===403||["invalid_token","permission_denied","unauthorized"].includes(code)?"authorization":status===402?"billing_blocked":"provider_failed";
const safeText=s=>s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"");
export async function runReadOnlyPilot(session,catalog,{confirm=false,fetchImpl=fetch,signal}={}){
 if(confirm!==true)throw error("operator_confirmation_required");
 if(!session?.planScope||typeof session.tokens?.access_token!=="string"||!session.tokens.access_token)throw error("authorization");
 if(!Array.isArray(catalog)||!catalog.some(m=>m.slug===PILOT_MODEL))throw error("model_unavailable");
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),90000);
 const combined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
 let reader;
 try{
   const response=await fetchImpl(ENDPOINT,{method:"POST",headers:{Authorization:"Bearer "+session.tokens.access_token,"Content-Type":"application/json",Accept:"text/event-stream"},body:JSON.stringify({model:PILOT_MODEL,input:[{role:"user",content:PILOT_PROMPT}],store:false,stream:true,max_output_tokens:512,tools:[]}),redirect:"error",signal:combined});
   if(!response.ok){try{await response.body?.cancel();}catch{}throw error(classify(null,response.status));}
   if(!response.headers?.get("content-type")?.toLowerCase().includes("text/event-stream")||!response.body)throw error("invalid_stream");
   reader=response.body.getReader();const decoder=new TextDecoder();let pending="",bytes=0,answer="",completed=null;
   function event(raw){
     const lines=raw.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).replace(/^ /,""));
     if(!lines.length)return;const value=lines.join("\n");if(value==="[DONE]")return;
     let e;try{e=JSON.parse(value);}catch{throw error("invalid_stream");}
     if(completed)throw error("invalid_stream");
     if(e.type==="response.output_text.delta"){
       if(typeof e.delta!=="string"||answer.length+e.delta.length>MAX_TEXT)throw error("output_limit");
       answer+=e.delta;
     }else if(e.type==="response.completed"){
       if(e.response?.status!=="completed"||!/^resp_[A-Za-z0-9_-]{1,200}$/.test(e.response.id||"")||!answer.trim())throw error("incomplete");
       const usage=e.response.usage||{},count=k=>Number.isSafeInteger(usage[k])&&usage[k]>=0?usage[k]:null;
       completed={outcome:"completed",model:PILOT_MODEL,responseId:e.response.id,usage:{inputTokens:count("input_tokens"),outputTokens:count("output_tokens"),totalTokens:count("total_tokens")},text:safeText(answer)};
     }else if(e.type==="response.failed"||e.type==="error")throw error(classify(e.response?.error?.code||e.code));
     else if(e.type==="response.incomplete")throw error("incomplete");
     else if(e.type==="response.output_item.added"&&!["message","reasoning"].includes(e.item?.type))throw error("unexpected_tool");
   }
   for(;;){
     const {value,done}=await reader.read();if(done){pending+=decoder.decode();break;}
     bytes+=value.byteLength;if(bytes>MAX_STREAM)throw error("stream_limit");
     pending+=decoder.decode(value,{stream:true});let match;
     while((match=/\r?\n\r?\n/.exec(pending))){const raw=pending.slice(0,match.index);pending=pending.slice(match.index+match[0].length);event(raw);}
     if(completed)break;
   }
   if(!completed&&pending.trim())event(pending);
   if(!completed)throw error("incomplete");
   return completed;
 }catch(e){if(combined.aborted)throw error(signal?.aborted?"cancelled":"timeout");if(e?.code&&["quota_or_rate_limit","authorization","billing_blocked","provider_failed","invalid_stream","output_limit","incomplete","unexpected_tool","stream_limit"].includes(e.code))throw e;throw error("connection_or_protocol_failure");}
 finally{clearTimeout(timeout);try{await reader?.cancel();}catch{}}
}
