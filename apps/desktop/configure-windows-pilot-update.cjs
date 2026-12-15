"use strict";
// Build-time configuration only. No production signing key is generated here.
const fs=require("node:fs");
const path=require("node:path");
const {parseTrust}=require("./windows-pilot-update.cjs");
function configure({directory=__dirname,env=process.env}={}){
 const publisherSha256=String(env.DESKTOP_WINDOWS_CERT_SHA256||"").replaceAll(":","").toLowerCase();
 const publisherName=String(env.DESKTOP_WINDOWS_PUBLISHER_NAME||"").trim();
 if(!publisherName||publisherName.length>512||/[\r\n]/.test(publisherName))throw Error("Windows publisher name required");
 const publicKey=String(env.DESKTOP_PILOT_UPDATE_PUBLIC_KEY||"");
 const trust={schema:1,publicKey,publisherSha256};
 parseTrust(trust);
 const config=JSON.parse(fs.readFileSync(path.join(directory,"pilot-builder.json"),"utf8"));
 const pkgPath=path.join(directory,"package.json"),pkg=JSON.parse(fs.readFileSync(pkgPath,"utf8"));
 if(config.extraMetadata.adminervaBuildChannel!=="restricted-pilot"||config.appId!=="io.adminerva.desktop.schoolpilot")throw Error("Unexpected pilot identity");
 pkg.version=config.extraMetadata.version;
 if(pkg.dependencies?.["electron-updater"]!=="6.8.11")throw Error("Pinned updater dependency required");
 config.files.push("desktop-pilot-update-contract.cjs","windows-pilot-update.cjs","pilot-update-trust.json");
 config.win.signtoolOptions={...config.win.signtoolOptions,publisherName:[publisherName]};
 config.win.verifyUpdateCodeSignature=true;
 config.publish={provider:"generic",url:"https://adminerva-org.github.io/Adminerva/native-pilot-updates/"};
 config.extraMetadata.adminervaWindowsUpdateEnabled=true;
 fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"pilot-update-trust.json"),JSON.stringify(trust,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"pilot-windows-update-builder.json"),JSON.stringify(config,null,2)+"\n");
}
if(require.main===module)configure();
module.exports={configure};
