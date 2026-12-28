import test from "node:test";
import assert from "node:assert/strict";
import {createHash,webcrypto} from "node:crypto";
import {readFileSync} from "node:fs";
import {createMobilePairing,exchangeMobilePairing,MobilePairingError} from "../apps/mobile/mobile-pairing.mjs";
test("mobile cryptographic challenge matches the existing server protocol",async()=>{
 for(const kind of ["android","ios"]){
  const p=await createMobilePairing(kind,{cryptoImpl:webcrypto});
  assert.match(p.flowId,/^[A-Za-z0-9_-]{43}$/);
  assert.match(p.confirmationCode,/^\d{8}$/);
  assert.equal(createHash("sha256").update(Buffer.from(p.verifier,"base64url")).digest("base64url"),p.challenge);
  assert.equal(p.browserUrl,"https://adminerva-org.github.io/Adminerva/native-connect.html?flow="+p.flowId);
  assert.ok(!p.browserUrl.includes(p.verifier)&&!p.browserUrl.includes(p.confirmationCode));
  const requests=[];
  const fetchImpl=async(url,opts)=>{
   assert.match(url,/^https:\/\/asia-southeast1-reporeview-e7ca4\.cloudfunctions\.net\/nativeClientHandoff$/);
   assert.equal(opts.redirect,"error");
   assert.equal(opts.credentials,"omit");
   requests.push(JSON.parse(opts.body).data);
   return {ok:true,json:async()=>({result:{state:"waiting"}})};
  };
  await exchangeMobilePairing("begin",p,{fetchImpl});
  await exchangeMobilePairing("redeem",p,{fetchImpl});
  assert.deepEqual(requests[0],{action:"begin",flowId:p.flowId,clientKind:kind,challenge:p.challenge,confirmationCode:p.confirmationCode});
  assert.deepEqual(requests[1],{action:"redeem",flowId:p.flowId,verifier:p.verifier});
 }
});
test("mobile public preview does not include or invoke pilot auth",()=>{
 const prepare=readFileSync(new URL("../apps/mobile/prepare-preview.mjs",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/preview-index.html",import.meta.url),"utf8");
 assert.doesNotMatch(prepare,/mobile-pairing\.mjs/);
 assert.doesNotMatch(entry,/mobile-pairing\.mjs|nativeClientHandoff/);
});
test("invalid or premature credentials are rejected",async()=>{
 const p=await createMobilePairing("android",{cryptoImpl:webcrypto});
 const fetchImpl=async()=>({ok:true,json:async()=>({result:{state:"authorized",uid:"test",customToken:"short"}})});
 await assert.rejects(exchangeMobilePairing("redeem",p,{fetchImpl}));
 await assert.rejects(exchangeMobilePairing("begin",p,{fetchImpl}));
 await assert.rejects(createMobilePairing("desktop",{cryptoImpl:webcrypto}));
});

test("begin failures use fixed safe categories without exposing server text",async()=>{
 const p=await createMobilePairing("android",{cryptoImpl:webcrypto});
 for(const [status,backend,reason] of [[400,"FAILED_PRECONDITION","service-not-ready"],[429,"RESOURCE_EXHAUSTED","rate-limited"],[503,"UNAVAILABLE","service-unavailable"],[404,"NOT_FOUND","service-unavailable"],[400,"INVALID_ARGUMENT","start-failed"]]){
  await assert.rejects(exchangeMobilePairing("begin",p,{fetchImpl:async()=>({ok:false,status,json:async()=>({error:{status:backend,message:"private backend detail"}})})}),error=>error instanceof MobilePairingError&&error.reason===reason&&!String(error).includes("private backend detail"));
 }
 await assert.rejects(exchangeMobilePairing("begin",p,{fetchImpl:async()=>{throw new TypeError("private network detail");}}),error=>error.reason==="network-error"&&!String(error).includes("private network detail"));
});
test("native callable allows local origins without broadening general function CORS",()=>{
 const source=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");
 assert.match(source,/exports\.nativeClientHandoff=onCall\(\s*\{\.\.\.callOptions,cors:\[\.\.\.callOptions\.cors,"https:\/\/localhost","capacitor:\/\/localhost"\]/);
 assert.doesNotMatch(source.split("\n").find(l=>l.startsWith("const callOptions=")),/localhost|capacitor:/);
});

test("native handoff binds only its dedicated runtime secret",()=>{
 const source=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");
 const options=source.split("exports.nativeClientHandoff=onCall(")[1].split("\n")[1];
 assert.match(options,/secrets:\[defineSecret\("ADMINERVA_NATIVE_HANDOFF_RATE_SECRET"\)\]/);
 assert.doesNotMatch(source.split("\n").find(l=>l.startsWith("const callOptions=")),/ADMINERVA_NATIVE_HANDOFF_RATE_SECRET/);
});
