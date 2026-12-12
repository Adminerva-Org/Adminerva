"use strict";
const fs=require("node:fs"),path=require("node:path");
function configure({directory=__dirname}={}){
 const cfg=JSON.parse(fs.readFileSync(path.join(directory,"pilot-builder.json"),"utf8"));
 const file=path.join(directory,"package.json"),pkg=JSON.parse(fs.readFileSync(file,"utf8"));
 if(cfg.appId!=="io.adminerva.desktop.schoolpilot"||cfg.extraMetadata.adminervaBuildChannel!=="restricted-pilot"||cfg.publish!==null||pkg.dependencies?.["electron-updater"]||cfg.files.some(f=>/pilot-update|electron-updater/.test(f)))throw Error("Unexpected Store staging source");
 // Store upload packages are signed by Microsoft. Never use this config for NSIS.
 cfg.directories={...cfg.directories,output:"dist-store-staging"};
 cfg.win={...cfg.win,target:"dir",signAndEditExecutable:false};
 delete cfg.nsis;delete cfg.mac;
 cfg.forceCodeSigning=false;cfg.publish=null;
 cfg.extraMetadata={...cfg.extraMetadata,adminervaStoreManagedUpdates:true};
 pkg.version=cfg.extraMetadata.version;
 if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version))throw Error("Invalid school pilot version");
 fs.writeFileSync(file,JSON.stringify(pkg,null,2)+"\n");
 fs.writeFileSync(path.join(directory,"store-staging-builder.json"),JSON.stringify(cfg,null,2)+"\n");
 return cfg;
}
if(require.main===module)configure();
module.exports={configure};
