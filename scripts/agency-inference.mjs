// First live inference pilot: one fixed, synthetic read-only review.
// No tools, files, repository context, external commands, paid fallback or retry.
const ENDPOINT="https://api.openai.com/v1/responses";
export const PILOT_MODEL="gpt-6.2-sol";
export const PILOT_PROMPT="Review this synthetic JavaScript snippet (not production code): function average(xs) { return xs.reduce((a,b)=>a+b,0)/xs.length; } Identify the empty-array edge case and suggest one explicit behavior and two tests. Answer in no more than 80 words. Do not run any tools.";
const MAX_STREAM=1024*1024,MAX_TEXT=8000;
const error=code=>Object.assign(new Error(code),{code});
const knownCodes=new Set(["rate_limit_exceeded","insufficient_quota","usage_limit_reached","quota_exceeded","subscription_sharing_usage_limit_exceeded","subscription_sharing_usage_unavailable","subscription_sharing_unsupported_capability","subscription_sharing_user_not_eligible","subscription_sharing_route_not_supported","subscription_sharing_invalid_user","chatpass_v2_scope_not_authorized","chatpass_v2_invalid_authorization_context","subscription_sharing_user_unavailable","invalid_token","permission_denied","unauthorized","invalid_request_error","unsupported_parameter","invalid_value"]);
const classify=(code,status)=>{
 if(code==="subscription_sharing_unsupported_capability"||code==="unsupported_parameter")return "unsupported_capability";
 if(code==="subscription_sharing_usage_unavailable"||code==="subscription_sharing_user_unavailable")return "provider_unavailable";
 if(status===429||["rate_limit_exceeded","insufficient_quota","usage_limit_reached","quota_exceeded","subscription_sharing_usage_limit_exceeded"].includes(code))return "quota_or_rate_limit";
 if(status===401||status===403||["invalid_token","permission_denied","unauthorized","subscription_sharing_user_not_eligible","subscription_sharing_route_not_supported","subscription_sharing_invalid_user","chatpass_v2_scope_not_authorized","chatpass_v2_invalid_authorization_context"].includes(code))return "authorization";
 if(status===402)return "billing_blocked";
 if(status===503)return "provider_unavailable";
 return "provider_failed";
};
// Only bounded non-secret protocol metadata is printable. Never print raw body,
// tokens, header collections, provider messages or arbitrary error parameters.
const knownParams=new Set(["model","input","store","stream","tools","max_output_tokens","max_tool_calls","background","conversation","temperature","service_tier","previous_response_id","reasoning","text"]);
function failureDetails(data){
 const e=data?.error||data?.response?.error||data;
 return {bodyShape:data?.error?"error_object":data?.response?.error?"response_error":typeof data?.detail==="string"?"detail":data&&typeof data==="object"?"other_json":"non_json",providerCode:knownCodes.has(e?.code)?e.code:e?.code?"unrecognized":null,param:knownParams.has(e?.param)?e.param:e?.param?"other":null};
}
async function readDiagnosticBody(body){
 if(!body)return null;
 const reader=body.getReader();let length=0,text="";const decoder=new TextDecoder();
 try{for(;;){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;if(length>32768)return null;text+=decoder.decode(value,{stream:true});}return JSON.parse(text+decoder.decode());}
 catch{return null;}finally{try{await reader.cancel();}catch{}}
}
const safeText=s=>s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"");
export async function runReadOnlyPilot(session,catalog,options={}){return runReadOnlyReview(session,catalog,PILOT_PROMPT,options);}
export async function runReadOnlyReview(session,catalog,prompt,{confirm=false,fetchImpl=fetch,signal,onProgress=()=>{}}={}){
 if(typeof prompt!=="string"||!prompt.trim()||prompt.length>12000)throw error("invalid_prompt");
 if(confirm!==true)throw error("operator_confirmation_required");
 if(!session?.planScope||typeof session.tokens?.access_token!=="string"||!session.tokens.access_token)throw error("authorization");
 if(!Array.isArray(catalog)||!catalog.some(m=>m.slug===PILOT_MODEL))throw error("model_unavailable");
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),90000);
 const combined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
 const reported=new Set();const progress=phase=>{if(reported.has(phase))return;reported.add(phase);try{onProgress(phase);}catch{}};
 let reader;const diagnostics={httpStatus:null,contentType:null,requestId:null,events:0,lastEvent:null,stage:"request"};
 try{
   progress("request_initiated");
   const response=await fetchImpl(ENDPOINT,{method:"POST",headers:{Authorization:"Bearer "+session.tokens.access_token,"Content-Type":"application/json",Accept:"text/event-stream"},body:JSON.stringify({model:PILOT_MODEL,input:[{role:"user",content:prompt}],store:false,stream:true}),redirect:"error",signal:combined});
   diagnostics.httpStatus=response.status;
   const media=(response.headers?.get("content-type")||"").split(";")[0].trim().toLowerCase();
   diagnostics.contentType=["text/event-stream","application/json","text/plain","text/html","application/octet-stream"].includes(media)?media:media?"other":"missing";
   const requestId=response.headers?.get("x-request-id");
   diagnostics.requestId=typeof requestId==="string"&&/^req_[a-zA-Z0-9_-]{1,128}$/.test(requestId)?requestId:null;
   diagnostics.stage="headers";
   if(!response.ok||media==="application/json"){
     const data=await readDiagnosticBody(response.body);Object.assign(diagnostics,failureDetails(data));
     const code=data?.error?.code||data?.response?.error?.code||data?.code;
     throw error(!response.ok||code||data?.detail?classify(code,response.status):"invalid_stream");
   }
   if(!response.body||!["text/event-stream","text/plain","application/octet-stream",""].includes(media))throw error("invalid_stream");
   diagnostics.stage="stream";progress("response_open");
   reader=response.body.getReader();const decoder=new TextDecoder();let pending="",bytes=0,answer="",completed=null;
   function event(raw){
     const lines=raw.split(/\r\n|\n|\r/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).replace(/^ /,""));
     if(!lines.length)return;const value=lines.join("\n");if(value==="[DONE]")return;
     if(completed)return; // terminal response already validated; ignore trailing framing
     let e;try{e=JSON.parse(value);}catch{diagnostics.stage="event_json";throw error("invalid_stream");}
     if(!e||typeof e!=="object"||typeof e.type!=="string"){diagnostics.stage="event_shape";throw error("invalid_stream");}
     diagnostics.events++;
     diagnostics.lastEvent=["response.created","response.in_progress","response.output_item.added","response.output_item.done","response.content_part.added","response.content_part.done","response.output_text.delta","response.output_text.done","response.completed","response.failed","response.incomplete","error"].includes(e.type)?e.type:"other";
     if(e.type==="response.output_text.delta"){
       if(typeof e.delta!=="string"||answer.length+e.delta.length>MAX_TEXT)throw error("output_limit");
       answer+=e.delta;if(e.delta.length)progress("output_received");
     }else if(e.type==="response.completed"){
       if(e.response?.status!=="completed"||!/^resp_[A-Za-z0-9_-]{1,200}$/.test(e.response.id||"")||!answer.trim())throw error("incomplete");
       const usage=e.response.usage||{},count=k=>Number.isSafeInteger(usage[k])&&usage[k]>=0?usage[k]:null;
       completed={outcome:"completed",model:PILOT_MODEL,responseId:e.response.id,usage:{inputTokens:count("input_tokens"),outputTokens:count("output_tokens"),totalTokens:count("total_tokens")},text:safeText(answer)};
     }else if(e.type==="response.failed"||e.type==="error"){Object.assign(diagnostics,failureDetails(e));throw error(classify(e.response?.error?.code||e.code));}
     else if(e.type==="response.incomplete")throw error("incomplete");
     else if(["response.output_item.added","response.output_item.done"].includes(e.type)&&!["message","reasoning"].includes(e.item?.type))throw error("unexpected_tool");
   }
   for(;;){
     const {value,done}=await reader.read();if(done){pending+=decoder.decode();break;}
     bytes+=value.byteLength;if(bytes>MAX_STREAM)throw error("stream_limit");
     pending+=decoder.decode(value,{stream:true});let match;
     while((match=/\r\n\r\n|\n\n|\r\r|\r\n\n|\n\r\n/.exec(pending))){const raw=pending.slice(0,match.index);pending=pending.slice(match.index+match[0].length);event(raw);}
     if(completed)break;
   }
   if(!completed&&pending.trim())event(pending);
   if(!completed)throw error("incomplete");
   return {...completed,diagnostics};
 }catch(e){
   const code=combined.aborted?(signal?.aborted?"cancelled":"timeout"):["quota_or_rate_limit","authorization","billing_blocked","provider_failed","provider_unavailable","unsupported_capability","invalid_stream","output_limit","incomplete","unexpected_tool","stream_limit"].includes(e?.code)?e.code:"connection_or_protocol_failure";
   throw Object.assign(error(code),{diagnostics});
 }
 finally{clearTimeout(timeout);try{await reader?.cancel();}catch{}}
}
