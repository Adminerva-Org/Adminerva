import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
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
