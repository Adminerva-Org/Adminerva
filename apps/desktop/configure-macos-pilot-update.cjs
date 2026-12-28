"use strict";
const fs=require("node:fs"),path=require("node:path");
const {parseMacTrust}=require("./macos-pilot-update.cjs");
function configure({directory=__dirname,env=process.env}={}){
 const trust={schema:1,publicKey:String(env.DESKTOP_PILOT_UPDATE_PUBLIC_KEY||""),teamId:String(env.APPLE_TEAM_ID||"")};
 parseMacTrust(trust);
 const config=JSON.parse(fs.readFileSync(path.join(directory,"pilot-builder.json"),"utf8"));
 const pkgPath=path.join(directory,"package.json"),pkg=JSON.parse(fs.readFileSync(pkgPath,"utf8"));
 if(config.extraMetadata.adminervaBuildChannel!=="restricted-pilot"||config.appId!=="io.adminerva.desktop.schoolpilot")throw Error("Unexpected pilot identity");
 pkg.version=config.extraMetadata.version;
 if(pkg.dependencies?.["electron-updater"]!=="6.8.11")throw Error("Pinned updater dependency required");
 config.files.push("desktop-pilot-update-contract.cjs","macos-pilot-update.cjs","pilot-update-trust.json");
 config.mac.target=[{target:"dmg",arch:["universal"]},{target:"zip",arch:["universal"]}];
 config.publish={provider:"generic",url:"https://adminerva-org.github.io/Adminerva/native-pilot-updates/"};
 config.extraMetadata.adminervaMacUpdateEnabled=true;
 fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"pilot-update-trust.json"),JSON.stringify(trust,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"pilot-macos-update-builder.json"),JSON.stringify(config,null,2)+"\n");
}
if(require.main===module)configure();
module.exports={configure};
