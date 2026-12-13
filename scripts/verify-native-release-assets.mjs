/** Verify the canonical official native release index against a separately
 * trusted Ed25519 public key and exact local installer bytes. This preflight
 * does NOT verify OS publisher signatures or publish/install any artifact.
 */
import {createHash,createPublicKey,verify} from "node:crypto";
import {createReadStream} from "node:fs";
import {lstat,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseNativeReleaseIndex} from "../js/core/native-release-index.mjs";

export function verifySignedNativeIndex({indexBytes,signature,publicKey}){
 if(!Buffer.isBuffer(indexBytes)||indexBytes.length===0||indexBytes.length>16384||
  !Buffer.isBuffer(signature)||signature.length!==64)throw Error("Invalid signed release metadata");
 const key=publicKey?.type==="public"?publicKey:createPublicKey(publicKey);
 if(key.asymmetricKeyType!=="ed25519"||!verify(null,indexBytes,key,signature))
  throw Error("Release metadata signature is not trusted");
 const listing=parseNativeReleaseIndex(JSON.parse(indexBytes.toString("utf8")));
 if(Object.keys(listing).length===0)throw Error("No official release assets listed");
 return listing;
}
export async function verifyNativeReleaseAssets({indexBytes,signature,publicKey,directory}){
 const listing=verifySignedNativeIndex({indexBytes,signature,publicKey});
 const checks=[];
 for(const [platform,release] of Object.entries(listing)){
  for(const asset of release.assets){
   const name=new URL(asset.url).pathname.split("/").at(-1);
   const file=join(directory,name);
   const info=await lstat(file);
   if(!info.isFile()||info.isSymbolicLink()||info.size<=0)throw Error("Expected regular installer: "+name);
   const hash=createHash("sha256");
   for await(const chunk of createReadStream(file))hash.update(chunk);
   if(hash.digest("hex")!==asset.sha256)throw Error("Installer SHA-256 mismatch: "+name);
   checks.push({platform,version:release.version,architecture:asset.arch,name,bytes:info.size,sha256:asset.sha256});
  }
 }
 return checks;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const [index,signature,publicKey,directory]=process.argv.slice(2);
 if(!index||!signature||!publicKey||!directory){
  console.error("Usage: node scripts/verify-native-release-assets.mjs INDEX_JSON SIGNATURE_BINARY TRUSTED_PUBLIC_KEY_PEM ASSET_DIR");
  process.exitCode=1;
 }else{
  try{
   const checks=await verifyNativeReleaseAssets({indexBytes:await readFile(index),signature:await readFile(signature),publicKey:await readFile(publicKey),directory});
   console.log(JSON.stringify({metadataSignatureVerified:true,assetDigestsVerified:true,osPublisherSignatureVerified:false,assets:checks},null,2));
  }catch(error){console.error(error.message);process.exitCode=1;}
 }
}
