"use strict";
// Common signed desktop-pilot update contract. Platform-specific install
// behavior remains in the corresponding native updater owner.
const {verify,createHash,createPublicKey}=require("node:crypto");
const {createReadStream}=require("node:fs");
const {lstat}=require("node:fs/promises");
const {compareVersions}=require("./update-check.cjs");
const BASE="https://adminerva-org.github.io/Adminerva/";
const RELEASE="https://github.com/Adminerva-Org/Adminerva/releases/download/";
const APP_ID="io.adminerva.desktop.schoolpilot";
const MAX_BYTES=512*1024*1024;
const TARGETS=Object.freeze({
 windows:Object.freeze({arch:"x64",suffix:"-win-x64.exe",tagSuffix:"",index:BASE+"native-windows-pilot-update.json"}),
 macos:Object.freeze({arch:"universal",suffix:"-mac-universal.zip",tagSuffix:"-mac",index:BASE+"native-macos-pilot-update.json"})
});
function parsePublicKey(value){
 if(value?.schema!==1||typeof value.publicKey!=="string")throw Error("Pilot update trust is not configured");
 const publicKey=createPublicKey(value.publicKey);
 if(publicKey.asymmetricKeyType!=="ed25519")throw Error("Invalid update signing key");
 return publicKey;
}
function verifyDescriptor(bytes,signature,trust,{now=Date.now(),platform="windows"}={}){
 const target=TARGETS[platform];if(!target)throw Error("Unsupported update platform");
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>8192||
    !Buffer.isBuffer(signature)||signature.length!==64||
    !verify(null,bytes,trust.publicKey,signature))throw Error("Untrusted pilot update metadata");
 const row=JSON.parse(bytes.toString("utf8"));
 if(row?.schema!==1||row.channel!=="restricted-pilot"||row.appId!==APP_ID||
    row.platform!==platform||row.arch!==target.arch||
    !Number.isSafeInteger(row.issuedAtMs)||!Number.isSafeInteger(row.expiresAtMs)||
    row.issuedAtMs>now+60000||row.expiresAtMs<=now||row.expiresAtMs<=row.issuedAtMs||
    row.expiresAtMs-row.issuedAtMs>30*86400000||
    !Number.isSafeInteger(row.bytes)||row.bytes<=0||row.bytes>MAX_BYTES)
  throw Error("Invalid or expired pilot update metadata");
 compareVersions(row.version,row.version);
 const filename="Adminerva-School-Pilot-"+row.version+target.suffix;
 if(row.filename!==filename||row.url!==RELEASE+"desktop-pilot-v"+row.version+target.tagSuffix+"/"+filename||
    typeof row.sha512!=="string"||!(/^[A-Za-z0-9+/]{86}==$/.test(row.sha512))||
    Buffer.from(row.sha512,"base64").length!==64||
    Buffer.from(row.sha512,"base64").toString("base64")!==row.sha512)
  throw Error("Invalid update asset");
 return Object.freeze({version:row.version,filename,url:row.url,bytes:row.bytes,sha512:row.sha512,expiresAtMs:row.expiresAtMs});
}
async function boundedFetch(url,max,{fetchImpl=fetch}={}){
 const response=await fetchImpl(url,{redirect:"error",cache:"no-store",credentials:"omit",signal:AbortSignal.timeout(10000)});
 if(!response.ok||Number(response.headers.get("content-length"))>max||!response.body)throw Error("Update listing unavailable");
 const reader=response.body.getReader(),chunks=[];let count=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>max)throw Error("Update listing too large");chunks.push(Buffer.from(value));}
 }finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(chunks,count);
}
async function fetchDescriptor(trust,options={}){
 const platform=options.platform||"windows",target=TARGETS[platform];if(!target)throw Error("Unsupported update platform");
 const [bytes,signature]=await Promise.all([boundedFetch(target.index,8192,options),boundedFetch(target.index+".sig",64,options)]);
 return verifyDescriptor(bytes,signature,trust,{platform});
}
function validateUpdaterInfo(info,row){
 const files=info?.files;
 if(info?.version!==row.version||!Array.isArray(files)||files.length!==1||
    info.packages!=null||info.path!==row.filename||info.sha512!==row.sha512||
    files[0]?.url!==row.filename||files[0]?.sha512!==row.sha512||
    files[0]?.size!==row.bytes||files[0]?.packageInfo!=null)
  throw Error("Installer metadata does not match the signed descriptor");
}
async function verifyBytes(file,row){
 const stat=await lstat(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==row.bytes)throw Error("Installer size mismatch");
 const hash=createHash("sha512");
 for await(const chunk of createReadStream(file))hash.update(chunk);
 if(hash.digest("base64")!==row.sha512)throw Error("Installer checksum mismatch");
}
module.exports={APP_ID,TARGETS,parsePublicKey,verifyDescriptor,fetchDescriptor,validateUpdaterInfo,verifyBytes};
