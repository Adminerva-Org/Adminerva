/** In-memory lifecycle for the restricted Android/iOS account pairing.
 * No public preview imports this module. The native host must supply a
 * browser opener, account-isolated session admission and rollback adapters.
 * No persistent identifiers, tokens or school data are written here.
 */
import {createMobilePairing,exchangeMobilePairing,MobilePairingError} from "./mobile-pairing.mjs";
const MAX_AGE=5*60*1000;
const TERMINAL=new Set(["idle","canceled","expired","unavailable","error"]);
export function createMobileSignInController({
 kind,makePairing=createMobilePairing,exchange=exchangeMobilePairing,
 openBrowser,admitSession,rollbackSession,redeemInHost=null,now=Date.now,isOnline=()=>true,onChange=()=>{}
}={}){
 if(!["android","ios"].includes(kind)||typeof openBrowser!=="function"||typeof rollbackSession!=="function"||
    (typeof redeemInHost!=="function"&&typeof admitSession!=="function"))
  throw Error("Native browser and private-session adapters are required");
 let status=Object.freeze({state:"idle"}),flow=null,work=null,canceling=null;
 function publish(state,extra={}){
  status=Object.freeze({state,...extra});
  try{onChange(status);}catch{} // UI callbacks cannot alter the security state
  return status;
 }
 const live=f=>flow===f&&!f.abort.signal.aborted;
 const expired=f=>now()>=f.deadline;
 // Only a definite offline signal blocks transport; online does not prove reachability.
 const offline=()=>{try{return isOnline()===false;}catch{return false;}};
 const waiting=(f,extra={})=>publish("waiting",{code:f.pairing.confirmationCode,expiresAtMs:f.deadline,...extra});
 function terminal(f,state,extra={}){
  if(!live(f))return status;
  flow=null;
  return publish(state,extra);
 }
 function run(fn){
  if(work)return work;
  const job=Promise.resolve().then(fn);
  work=job;
  const clear=()=>{if(work===job)work=null;};
  job.then(clear,clear);
  return job;
 }
 async function revoke(f){
  // Server expiry is authoritative. Offline cancellation invalidates local work
  // immediately; the discarded verifier cannot be reused by this controller.
  if(f.pairing&&!offline())try{await exchange("cancel",f.pairing,{});}catch{}
 }
 function start(){
  if(work||canceling||flow||!TERMINAL.has(status.state))return Promise.resolve(status);
  if(offline())return Promise.resolve(publish("error",{reason:"connection-unavailable"}));
  const f={abort:new AbortController(),pairing:null,deadline:now()+MAX_AGE};
  flow=f;
  publish("starting");
  return run(async()=>{
   try{
    f.pairing=await makePairing(kind);
    if(!live(f))return status;
    const reply=await exchange("begin",f.pairing,{signal:f.abort.signal});
    if(!live(f))return status;
    if(reply.state!=="waiting"||!Number.isSafeInteger(reply.expiresAtMs))throw Error("Invalid begin response");
    f.deadline=Math.min(f.deadline,reply.expiresAtMs);
    if(expired(f)){await revoke(f);return terminal(f,"expired");}
    return waiting(f);
   }catch(error){
    if(live(f)){
     const allowed=["service-not-ready","rate-limited","service-unavailable","request-timeout","network-error"];
     const reason=error instanceof MobilePairingError&&allowed.includes(error.reason)?error.reason:"start-failed";
     // Preserve cleanup for uncertain failures, including transport errors.
     if(reason!=="service-not-ready"&&reason!=="rate-limited")await revoke(f);
     return terminal(f,"error",{reason});
    }
    return status;
   }
  });
 }
 function openAuthorization(){
  const f=flow;
  if(!f||!live(f)||work||status.state!=="waiting")return Promise.resolve(status);
  return run(async()=>{
   if(expired(f)){await revoke(f);return terminal(f,"expired");}
   if(offline())return waiting(f,{reason:"connection-unavailable"});
   publish("opening",{code:f.pairing.confirmationCode,expiresAtMs:f.deadline});
   // Only the original first-party URL, with the random reference, may open.
   try{
    const expected="https://adminerva-org.github.io/Adminerva/native-connect.html?flow="+f.pairing.flowId;
    if(!/^[A-Za-z0-9_-]{43}$/.test(f.pairing.flowId)||f.pairing.browserUrl!==expected)throw Error("Invalid browser URL");
    await openBrowser(expected);
    if(live(f)){if(expired(f)){await revoke(f);return terminal(f,"expired");}return waiting(f);}
   }catch{if(live(f)){if(expired(f)){await revoke(f);return terminal(f,"expired");}return waiting(f,{reason:"browser-unavailable"});}}
   return status;
  });
 }
 function check(){
  const f=flow;
  if(!f||!live(f)||work||status.state!=="waiting")return Promise.resolve(status);
  return run(async()=>{
   if(expired(f)){await revoke(f);return terminal(f,"expired");}
   if(offline())return waiting(f,{reason:"connection-unavailable"});
   publish("checking",{code:f.pairing.confirmationCode,expiresAtMs:f.deadline});
   let reply;
   try{reply=redeemInHost?await redeemInHost(f.pairing,{signal:f.abort.signal}):await exchange("redeem",f.pairing,{signal:f.abort.signal});}
   catch{
    if(live(f)&&redeemInHost){
     try{await rollbackSession();}catch{flow=null;return publish("locked",{reason:"cleanup-failed"});}
    }
    if(live(f)){if(expired(f)){await revoke(f);return terminal(f,"expired");}return waiting(f,{reason:"connection-unavailable"});}return status;
   }
   if(!live(f))return status; // cancellation wins over late network replies
   if(reply.state==="waiting"){if(expired(f)){await revoke(f);return terminal(f,"expired");}return waiting(f);}
   if(reply.state==="expired"||reply.state==="unavailable")return terminal(f,reply.state);
   if(redeemInHost){
    if(reply.state==="authorized"&&reply.admitted===true&&!Object.hasOwn(reply,"customToken"))return terminal(f,"connected");
    try{await rollbackSession();}catch{flow=null;return publish("locked",{reason:"cleanup-failed"});}
    return terminal(f,"error",{reason:"admission-failed"});
   }
   if(reply.state!=="authorized"||typeof reply.uid!=="string"||!reply.uid||reply.uid.length>128||
    typeof reply.customToken!=="string"||reply.customToken.length<32)return terminal(f,"error",{reason:"invalid-credential"});
   if(expired(f))return terminal(f,"expired"); // server token was consumed; never retry it
   publish("admitting");
   try{
    // The adapter must open the UID-specific private store, authenticate with
    // Firebase, verify canonical school membership, and confirm the same UID.
    const result=await admitSession({uid:reply.uid,customToken:reply.customToken,signal:f.abort.signal});
    if(!live(f)||result?.uid!==reply.uid||result?.admitted!==true)throw Error("Session not admitted");
    return terminal(f,"connected");
   }catch{
    // Rollback must clear auth and close the private workspace without
    // deleting unsynchronized recovery data, even if admission partly failed.
    try{await rollbackSession();}catch{
     flow=null;
     return publish("locked",{reason:"cleanup-failed"});
    }
    return live(f)?terminal(f,"error",{reason:"admission-failed"}):status;
   }
  });
 }
 function cancel(){
  if(canceling)return canceling;
  const f=flow;
  if(!f)return Promise.resolve(status);
  f.abort.abort();
  publish("canceling");
  const pending=work;
  const job=(async()=>{
   // A native owner may be waiting on a hidden bootstrap, not merely fetch.
   // Invalidate its generation before waiting for the in-flight operation.
   if(redeemInHost)try{await rollbackSession();}catch{flow=null;publish("locked",{reason:"cleanup-failed"});}
   try{await pending;}catch{}
   await revoke(f);
   if(flow===f)flow=null;
   if(status.state!=="locked")publish("canceled");
   return status;
  })();
  canceling=job;
  job.then(()=>{if(canceling===job)canceling=null;},()=>{if(canceling===job)canceling=null;});
  return job;
 }
 async function resume(){
  // The browser may close before its native open promise has settled.
  const f=flow,pending=work;
  if(pending)try{await pending;}catch{}
  return f&&live(f)?check():status;
 }
 function nativeSessionEnded(event){
  if(!redeemInHost)return status;
  // Only bounded, non-sensitive host outcomes affect this presentation.
  const reason=event?.reason;
  if(!["session-ended","recovery-required","cleanup-failed"].includes(reason))return status;
  if(reason==="cleanup-failed"){
   if(flow){flow.abort.abort();flow=null;}
   return publish("locked",{reason:"cleanup-failed"});
  }
  if(status.state==="connected"){
   if(reason==="recovery-required")return publish("error",{reason:"workspace-recovery"});
   return publish("idle");
  }
  // Revocation can race a native admission result. Prevent late connection.
  if(flow&&status.state==="checking"){
   flow.abort.abort();flow=null;
   return publish("error",{reason:reason==="recovery-required"?"workspace-recovery":"admission-failed"});
  }
  return status;
 }
 return Object.freeze({start,openAuthorization,check,resume,cancel,nativeSessionEnded,getStatus:()=>status});
}

/** Adapter for Capacitor App's appStateChange API, injected by the pilot host.
 * Do not poll in background or accept a deep-link token. The user can also
 * explicitly select Check authorization after returning to the app.
 */
export async function attachMobilePairingLifecycle(controller,app){
 if(typeof app?.addListener!=="function")throw Error("Native lifecycle adapter unavailable");
 const listener=await app.addListener("appStateChange",({isActive}={})=>{
  if(isActive===true)void controller.resume().catch(()=>{});
 });
 return async()=>{await listener.remove();};
}
