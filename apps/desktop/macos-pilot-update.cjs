"use strict";
const {parsePublicKey,fetchDescriptor,validateUpdaterInfo,verifyBytes}=require("./desktop-pilot-update-contract.cjs");
const {compareVersions}=require("./update-check.cjs");
function parseMacTrust(value){
 if(!/^[A-Z0-9]{10}$/.test(value?.teamId||""))throw Error("Apple pilot team not configured");
 return {publicKey:parsePublicKey(value),teamId:value.teamId};
}
async function runMacPilotUpdate({currentVersion,trust,fetchRelease=t=>fetchDescriptor(t,{platform:"macos"}),createUpdater,
 readiness,approveRestart,markStaging,verifyAsset=verifyBytes,now=Date.now}){
 const ready=()=>readiness()==="ready";
 if(!ready())return {state:"blocked"};
 const row=await fetchRelease(trust);
 if(compareVersions(row.version,currentVersion)<=0)return {state:"current"};
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 const updater=createUpdater(row.url.slice(0,row.url.lastIndexOf("/")+1));
 updater.autoDownload=false;
 updater.autoInstallOnAppQuit=false;
 updater.allowDowngrade=false;
 updater.allowPrerelease=false;
 updater.disableDifferentialDownload=true;
 updater.on("error",()=>{});
 const result=await updater.checkForUpdates();
 validateUpdaterInfo(result?.updateInfo,row);
 if(result?.isUpdateAvailable===false||!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 // Squirrel.Mac can stage the native update before the application quits.
 // Obtain explicit install/restart consent BEFORE downloading, not afterward.
 if(!await approveRestart(row.version))return {state:"declined"};
 if(!ready()||row.expiresAtMs<=now())return {state:"blocked"};
 // Keep school sign-in locked until this process ends, including on a failed
 // download. Never reopen a school workspace with a possibly staged update.
 markStaging();
 const files=await updater.downloadUpdate();
 if(!Array.isArray(files)||files.length!==1||typeof files[0]!=="string")throw Error("Unexpected macOS update archive");
 await verifyAsset(files[0],row);
 if(!ready()||row.expiresAtMs<=now())return {state:"restart-required"};
 // Native Squirrel.Mac checks the code-signing requirement of the running app.
 // The release build also verifies the signed bundle and Apple team in CI.
 updater.quitAndInstall();
 return {state:"install-requested",version:row.version};
}
module.exports={parseMacTrust,runMacPilotUpdate};
