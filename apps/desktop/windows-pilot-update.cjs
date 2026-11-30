"use strict";
// Dedicated Windows school-pilot updater. Public and development builds
// never include this module. The trust anchor is embedded by the signed build.
const {createPublicKey,verify,createHash}=require("node:crypto");
const {createReadStream}=require("node:fs");
const {lstat}=require("node:fs/promises");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const path=require("node:path");
const {compareVersions}=require("./update-check.cjs");
const INDEX="https://adminerva-org.github.io/Adminerva/native-windows-pilot-update.json";
const RELEASE="https://github.com/Adminerva-Org/Adminerva/releases/download/";
const APP_ID="io.adminerva.desktop.schoolpilot";
const MAX_BYTES=512*1024*1024;
function parseTrust(value){
 if(!value||value.schema!==1||typeof value.publicKey!=="string"||
    !/^[a-f0-9]{64}$/.test(value.publisherSha256||""))throw Error("Pilot update trust is not configured");
 const publicKey=createPublicKey(value.publicKey);
 if(publicKey.asymmetricKeyType!=="ed25519")throw Error("Invalid update signing key");
 return {publicKey,publisherSha256:value.publisherSha256};
}
function verifyDescriptor(bytes,signature,trust,{now=Date.now()}={}){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>8192||
    !Buffer.isBuffer(signature)||signature.length!==64||
    !verify(null,bytes,trust.publicKey,signature))throw Error("Untrusted pilot update metadata");
 const row=JSON.parse(bytes.toString("utf8"));
 if(row?.schema!==1||row.channel!=="restricted-pilot"||row.appId!==APP_ID||
    row.platform!=="windows"||row.arch!=="x64"||
    !Number.isSafeInteger(row.issuedAtMs)||!Number.isSafeInteger(row.expiresAtMs)||
    row.issuedAtMs>now+60000||row.expiresAtMs<=now||row.expiresAtMs<=row.issuedAtMs||
    row.expiresAtMs-row.issuedAtMs>30*86400000||
    !Number.isSafeInteger(row.bytes)||row.bytes<=0||row.bytes>MAX_BYTES)
  throw Error("Invalid or expired pilot update metadata");
 compareVersions(row.version,row.version);
 const filename="Adminerva-School-Pilot-"+row.version+"-win-x64.exe";
 if(row.filename!==filename||row.url!==RELEASE+"desktop-pilot-v"+row.version+"/"+filename||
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
 const [bytes,signature]=await Promise.all([boundedFetch(INDEX,8192,options),boundedFetch(INDEX+".sig",64,options)]);
 return verifyDescriptor(bytes,signature,trust);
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
async function verifyWindowsPublisher(file,row,trust){
 // Fixed command, no interpolated PowerShell source or renderer input.
 // Windows must report a valid signature and the independently pinned leaf certificate.
 const script="$ErrorActionPreference='Stop'; $p=$env:ADMINERVA_UPDATE_FILE; $s=Get-AuthenticodeSignature -LiteralPath $p; if ($s.Status -ne 'Valid' -or -not $s.SignerCertificate) { exit 1 }; $h=[System.Security.Cryptography.SHA256]::Create(); $digest=[BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData)).Replace('-','').ToLowerInvariant(); $v=(Get-Item -LiteralPath $p).VersionInfo.ProductVersion; Write-Output ($digest+'|'+$v)";
 const exe=path.win32.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
 const {stdout}=await promisify(execFile)(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",script],{windowsHide:true,timeout:20000,maxBuffer:4096,env:{...process.env,ADMINERVA_UPDATE_FILE:file}});
 const [digest,version]=stdout.trim().split("|");
 if(digest!==trust.publisherSha256||![row.version,row.version+".0"].includes(version))throw Error("Installer publisher or version mismatch");
}
async function runWindowsPilotUpdate({currentVersion,trust,fetchRelease=fetchDescriptor,createUpdater,
 readiness,confirmDownload,confirmInstall,verifyAsset=verifyBytes,verifyPublisher=verifyWindowsPublisher,now=Date.now}){
 const ready=()=>readiness()==="ready";
 if(!ready())return {state:"blocked"};
 const row=await fetchRelease(trust);
 if(compareVersions(row.version,currentVersion)<=0)return {state:"current"};
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 if(!await confirmDownload(row.version))return {state:"declined"};
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 const updater=createUpdater(row.url.slice(0,row.url.lastIndexOf("/")+1));
 updater.autoDownload=false;
 updater.autoInstallOnAppQuit=false;
 updater.allowDowngrade=false;
 updater.allowPrerelease=false;
 updater.disableWebInstaller=true;
 updater.disableDifferentialDownload=true;
 // Do not bypass platform publisher checks even though we verify the
 // downloaded bytes and pinned certificate independently below.
 updater.on("error",()=>{});
 const result=await updater.checkForUpdates();
 validateUpdaterInfo(result?.updateInfo,row);
 if(result?.isUpdateAvailable===false||!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 const files=await updater.downloadUpdate();
 if(!Array.isArray(files)||files.length!==1||typeof files[0]!=="string")throw Error("Unexpected installer download");
 await verifyAsset(files[0],row);
 await verifyPublisher(files[0],row,trust);
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 if(!await confirmInstall(row.version))return {state:"declined"};
 // Recheck bytes and publisher after the dialog, before initiating restart.
 await verifyAsset(files[0],row);
 await verifyPublisher(files[0],row,trust);
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 updater.quitAndInstall(true,true);
 return {state:"install-requested",version:row.version};
}
module.exports={INDEX,APP_ID,parseTrust,verifyDescriptor,fetchDescriptor,validateUpdaterInfo,verifyBytes,runWindowsPilotUpdate};
