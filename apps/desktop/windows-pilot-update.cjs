"use strict";
// Dedicated Windows school-pilot updater. Public and development builds
// never include this module. The trust anchor is embedded by the signed build.
const {APP_ID,TARGETS,parsePublicKey,verifyDescriptor,fetchDescriptor,validateUpdaterInfo,verifyBytes}=require("./desktop-pilot-update-contract.cjs");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const path=require("node:path");
const {compareVersions}=require("./update-check.cjs");
const INDEX=TARGETS.windows.index;
function parseTrust(value){
 if(!value||value.schema!==1||typeof value.publicKey!=="string"||
    !/^[a-f0-9]{64}$/.test(value.publisherSha256||""))throw Error("Pilot update trust is not configured");
 const publicKey=parsePublicKey(value);
 return {publicKey,publisherSha256:value.publisherSha256};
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
