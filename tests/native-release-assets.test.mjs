import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {candidateReceipt,verifyCandidateReceipt} from "../scripts/create-native-candidate-receipt.mjs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {verifySignedNativeIndex,verifyNativeReleaseAssets} from "../scripts/verify-native-release-assets.mjs";
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const name="Adminerva-1.0.0-windows-x64.exe",bytes=Buffer.from("synthetic binary fixture");
const listing={schema:1,channel:"official-release",platforms:{windows:{version:"1.0.0",status:"published",signatureVerified:true,assets:[{arch:"x64",url:"https://github.com/Adminerva-Org/Adminerva/releases/download/native-v1.0.0/"+name,sha256:createHash("sha256").update(bytes).digest("hex")}]}}};
const indexBytes=Buffer.from(JSON.stringify(listing)),signature=sign(null,indexBytes,privateKey);
test("signed metadata uses the canonical index and rejects changed bytes and another key",()=>{
 assert.equal(verifySignedNativeIndex({indexBytes,signature,publicKey}).windows.version,"1.0.0");
 assert.throws(()=>verifySignedNativeIndex({indexBytes:Buffer.concat([indexBytes,Buffer.from(" ")]),signature,publicKey}));
 assert.throws(()=>verifySignedNativeIndex({indexBytes,signature,publicKey:generateKeyPairSync("ed25519").publicKey}));
 const empty=Buffer.from(JSON.stringify({...listing,platforms:{}}));
 assert.throws(()=>verifySignedNativeIndex({indexBytes:empty,signature:sign(null,empty,privateKey),publicKey}),/No official/);
});
test("publication preflight verifies exact installer hashes and refuses missing or modified assets",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"adminerva-release-proof-"));
 try{
  const args={indexBytes,signature,publicKey,directory};
  await assert.rejects(verifyNativeReleaseAssets(args));
  await writeFile(join(directory,name),bytes);
  assert.equal((await verifyNativeReleaseAssets(args))[0].name,name);
  await writeFile(join(directory,name),Buffer.from("changed"));
  await assert.rejects(verifyNativeReleaseAssets(args),/SHA-256 mismatch/);
 }finally{await rm(directory,{recursive:true,force:true});}
});


test("restricted candidate receipt binds exact installer, publisher and source without promoting it",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"adminerva-candidate-"));
 try{
  for(const [platform,suffix,appId] of [["windows","win-x64.exe","io.adminerva.desktop.schoolpilot"],["android","android.apk","io.adminerva.mobile.schoolpilot"]]){
   const name="Adminerva-School-Pilot-0.2.0-"+suffix,file=join(directory,name);
   await writeFile(file,bytes);
   const args={platform,version:"0.2.0",file,publisherSha256:"a".repeat(64),sourceCommit:"b".repeat(40),runId:"1234",runAttempt:"1",updates:false};
   const row=await candidateReceipt(args);
   assert.equal(row.appId,appId);assert.equal(row.channel,"restricted-pilot");assert.equal(row.publication,"not-approved");
   assert.deepEqual(row.asset,{name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
   assert.equal(row.sourceCommit,args.sourceCommit);assert.equal(row.publisherSha256,args.publisherSha256);
   assert.equal(Object.hasOwn(row,"signatureVerified"),false);assert.equal(Object.hasOwn(row,"url"),false);
   for(const patch of [{platform:"ios"},{publisherSha256:"unknown"},{sourceCommit:"main"},{runId:"0"},{updates:"false"},{version:"0.2.1"},{file:join(directory,"preview.exe")}])await assert.rejects(candidateReceipt({...args,...patch}));
   await writeFile(file,"");await assert.rejects(candidateReceipt(args),/Invalid candidate installer/);
  }
 }finally{await rm(directory,{recursive:true,force:true});}
});

test("downloaded candidate evidence must match independently selected build and exact bytes",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"adminerva-verify-candidate-"));
 try{
  const expected={platform:"windows",version:"0.2.0",publisherSha256:"a".repeat(64),sourceCommit:"b".repeat(40),runId:"1234",runAttempt:"1",updates:false};
  const file=join(directory,"Adminerva-School-Pilot-0.2.0-win-x64.exe");
  await writeFile(file,bytes);
  const row=await candidateReceipt({...expected,file});
  const encode=value=>Buffer.from(JSON.stringify(value));
  const args={receiptBytes:encode(row),directory,expected};
  assert.deepEqual(await verifyCandidateReceipt(args),row);
  for(const patch of [{runAttempt:"2"},{sourceCommit:"c".repeat(40)},{publisherSha256:"d".repeat(64)},{updates:true},{version:"../0.2.0"}])
   await assert.rejects(verifyCandidateReceipt({...args,expected:{...expected,...patch}}));
  for(const altered of [{...row,publication:"approved"},{...row,asset:{...row.asset,name:"../installer.exe"}},{...row,url:"https://example.org"},{...row,asset:{...row.asset,bytes:String(row.asset.bytes)}},null])
   await assert.rejects(verifyCandidateReceipt({...args,receiptBytes:encode(altered)}));
  await assert.rejects(verifyCandidateReceipt({...args,receiptBytes:Buffer.alloc(8193)}));
  await writeFile(file,Buffer.from("altered installer"));
  await assert.rejects(verifyCandidateReceipt(args),/does not match/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
