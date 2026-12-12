/** Mobile pilot protocol foundation. Not imported by the public preview.
 * The caller must provide native system-browser and private session adapters.
 * No token, verifier, code or account is persisted by this module.
 */
const ROOT="https://adminerva-org.github.io/Adminerva/";
const ENDPOINT="https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/nativeClientHandoff";
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
export async function createMobilePairing(kind,{cryptoImpl=globalThis.crypto}={}){
 if(!["android","ios"].includes(kind))throw Error("Unsupported mobile platform");
 const random=()=>cryptoImpl.getRandomValues(new Uint8Array(32));
 const flowId=b64(random()),bytes=random();
 const verifier=b64(bytes);
 const challenge=b64(new Uint8Array(await cryptoImpl.subtle.digest("SHA-256",bytes)));
 // Rejection sampling avoids modulo bias in the independent eight-digit code.
 let code;
 do{code=cryptoImpl.getRandomValues(new Uint32Array(1))[0];}while(code>=4200000000);
 const confirmationCode=String(code%100000000).padStart(8,"0");
 return Object.freeze({kind,flowId,verifier,challenge,confirmationCode,
  browserUrl:ROOT+"native-connect.html?flow="+flowId});
}
export async function exchangeMobilePairing(action,pairing,{fetchImpl=globalThis.fetch,signal,timeoutMs=12000}={}){
 if(!["begin","redeem","cancel"].includes(action)||!pairing||!["android","ios"].includes(pairing.kind))throw Error("Invalid pairing action");
 const data={action,flowId:pairing.flowId};
 if(action==="begin")Object.assign(data,{clientKind:pairing.kind,challenge:pairing.challenge,confirmationCode:pairing.confirmationCode});
 else data.verifier=pairing.verifier;
 const abort=new AbortController();
 const forwardAbort=()=>abort.abort();
 if(signal?.aborted)forwardAbort();else signal?.addEventListener("abort",forwardAbort,{once:true});
 const timer=setTimeout(forwardAbort,timeoutMs);
 try{
 const response=await fetchImpl(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data}),redirect:"error",credentials:"omit",signal:abort.signal});
 if(!response.ok)throw Error("Device authorization unavailable");
 const payload=await response.json(),result=payload?.result;
 if(payload?.error||!result||!["waiting","authorized","expired","unavailable","canceled"].includes(result.state))throw Error("Invalid authorization response");
 if(result.state==="authorized"&&(action!=="redeem"||typeof result.uid!=="string"||!result.uid||result.uid.length>128||typeof result.customToken!=="string"||result.customToken.length<32))throw Error("Invalid authorization credential");
 return result;
 }finally{clearTimeout(timer);signal?.removeEventListener("abort",forwardAbort);}
}
