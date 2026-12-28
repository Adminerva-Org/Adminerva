"use strict";
// First-install package uses the exact existing restricted-pilot identity;
// no update feed, updater dependency, trust file or native permission is added.
const fs=require("node:fs"),path=require("node:path");
function configure({directory=__dirname,platform,env=process.env}={}){
 if(!["windows","macos"].includes(platform))throw Error("Unknown pilot platform");
 const config=JSON.parse(fs.readFileSync(path.join(directory,"pilot-builder.json"),"utf8"));
 const pkgPath=path.join(directory,"package.json"),pkg=JSON.parse(fs.readFileSync(pkgPath,"utf8"));
 if(config.appId!=="io.adminerva.desktop.schoolpilot"||config.extraMetadata.adminervaBuildChannel!=="restricted-pilot"||config.forceCodeSigning!==true||config.publish!==null||config.win.signAndEditExecutable!==true||config.mac.hardenedRuntime!==true||config.mac.notarize!==true)throw Error("Unexpected pilot signing configuration");
 if(pkg.dependencies?.["electron-updater"]||env.DESKTOP_PILOT_UPDATE_PUBLIC_KEY||config.files.some(f=>/pilot-update|electron-updater/.test(f)))throw Error("Unexpected updater in first-install build");
 if(config.extraMetadata.adminervaWindowsUpdateEnabled||config.extraMetadata.adminervaMacUpdateEnabled)throw Error("Unexpected update capability");
 if(platform==="windows"){
  const digest=String(env.DESKTOP_WINDOWS_CERT_SHA256||"").replaceAll(":","").toLowerCase();
  const publisher=String(env.DESKTOP_WINDOWS_PUBLISHER_NAME||"").trim();
  if(!/^[a-f0-9]{64}$/.test(digest)||!publisher||publisher.length>512||/[\r\n]/.test(publisher))throw Error("Windows publisher identity required");
  config.win.signtoolOptions={...config.win.signtoolOptions,publisherName:[publisher]};
 }else{
  if(!/^[A-Z0-9]{10}$/.test(String(env.APPLE_TEAM_ID||"")))throw Error("Apple publisher team required");
  config.mac.target=[{target:"dmg",arch:["universal"]}];
 }
 pkg.version=config.extraMetadata.version;
 if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version))throw Error("Invalid pilot version");
 fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"pilot-install-builder.json"),JSON.stringify(config,null,2)+"\n");
 return config;
}
if(require.main===module)configure({platform:process.argv[2]});
module.exports={configure};
