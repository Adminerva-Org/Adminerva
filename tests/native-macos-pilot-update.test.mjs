import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {verifyDescriptor,validateUpdaterInfo}=require("../apps/desktop/desktop-pilot-update-contract.cjs");
const {parseMacTrust,runMacPilotUpdate}=require("../apps/desktop/macos-pilot-update.cjs");
const {configure}=require("../apps/desktop/configure-macos-pilot-update.cjs");
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const config={schema:1,publicKey:publicKey.export({type:"spki",format:"pem"}),teamId:"ABCDE12345"};
const trust=parseMacTrust(config),now=Date.now();
const filename="Adminerva-School-Pilot-0.3.0-mac-universal.zip",data=Buffer.from("synthetic universal archive");
const descriptor={schema:1,channel:"restricted-pilot",appId:"io.adminerva.desktop.schoolpilot",platform:"macos",arch:"universal",version:"0.3.0",filename,url:"https://github.com/Adminerva-Org/Adminerva/releases/download/desktop-pilot-v0.3.0-mac/"+filename,bytes:data.length,sha512:createHash("sha512").update(data).digest("base64"),issuedAtMs:now-1000,expiresAtMs:now+60000};
function verified(value=descriptor,platform="macos"){const bytes=Buffer.from(JSON.stringify(value));return verifyDescriptor(bytes,sign(null,bytes,privateKey),trust,{now,platform});}
const row=verified(),info={version:row.version,path:row.filename,sha512:row.sha512,files:[{url:row.filename,size:row.bytes,sha512:row.sha512}]};
test("Mac update descriptor is restricted to a signed universal ZIP and its own channel",()=>{
 assert.equal(row.version,"0.3.0");
 assert.throws(()=>verified(descriptor,"windows"));
 for(const patch of [{arch:"arm64"},{arch:"x64"},{platform:"windows"},{channel:"official-release"},{filename:"wrong.dmg"},{url:descriptor.url.replace("-mac/","/")},{expiresAtMs:now-1}])assert.throws(()=>verified({...descriptor,...patch}));
 assert.throws(()=>parseMacTrust({...config,teamId:"wrong"}));
 validateUpdaterInfo(info,row);
 assert.throws(()=>validateUpdaterInfo({...info,files:[...info.files,{url:"other.dmg"}]},row));
});
function fixture(overrides={}){
 const calls=[];let state="ready";
 const updater={on(){},async checkForUpdates(){calls.push("check");return {updateInfo:info};},async downloadUpdate(){calls.push("download");return ["archive.zip"];},quitAndInstall(){calls.push("install");}};
 const args={currentVersion:"0.2.0",trust,fetchRelease:async()=>row,createUpdater:()=>updater,readiness:()=>state,approveRestart:async()=>{calls.push("approve");return true;},markStaging:()=>calls.push("lock"),verifyAsset:async()=>calls.push("verify"),now:()=>now,...overrides};
 return {args,calls,updater,setState:value=>state=value};
}
test("Mac requires restart approval before native staging, then verifies downloaded archive",async()=>{
 const f=fixture();
 assert.equal((await runMacPilotUpdate(f.args)).state,"install-requested");
 assert.deepEqual(f.calls,["check","approve","lock","download","verify","install"]);
 assert.equal(f.updater.autoDownload,false);assert.equal(f.updater.autoInstallOnAppQuit,false);
});
test("active sessions, downgrade, declined restart and metadata mismatch never stage an update",async()=>{
 const a=fixture();a.setState("school-session");assert.equal((await runMacPilotUpdate(a.args)).state,"blocked");assert.deepEqual(a.calls,[]);
 const b=fixture({currentVersion:"0.4.0"});assert.equal((await runMacPilotUpdate(b.args)).state,"current");
 const c=fixture({approveRestart:async()=>false});assert.equal((await runMacPilotUpdate(c.args)).state,"declined");assert.deepEqual(c.calls,["check"]);
 const d=fixture();d.updater.checkForUpdates=async()=>({updateInfo:{...info,version:"0.3.1"}});await assert.rejects(runMacPilotUpdate(d.args));assert.ok(!d.calls.includes("lock"));
});
test("failed staging remains locked; unexpected session or expired descriptor cannot request restart",async()=>{
 const a=fixture({verifyAsset:async()=>{throw Error("hash mismatch");}});await assert.rejects(runMacPilotUpdate(a.args));assert.ok(a.calls.includes("lock"));assert.ok(!a.calls.includes("install"));
 const b=fixture();b.args.verifyAsset=async()=>b.setState("recovery-window");
 assert.equal((await runMacPilotUpdate(b.args)).state,"restart-required");assert.ok(b.calls.includes("lock"));assert.ok(!b.calls.includes("install"));
});
test("signed Mac build uses one universal DMG and ZIP and isolates update trust from previews",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"mac-build-fixture-"));
 try{
  const base=JSON.parse(readFileSync("apps/desktop/pilot-builder.json","utf8"));
  const pkg=JSON.parse(readFileSync("apps/desktop/package.json","utf8"));
  await writeFile(join(dir,"pilot-builder.json"),JSON.stringify(base));
  await writeFile(join(dir,"package.json"),JSON.stringify({...pkg,dependencies:{"electron-updater":"6.8.11"}}));
  assert.throws(()=>configure({directory:dir,env:{}}));
  configure({directory:dir,env:{APPLE_TEAM_ID:config.teamId,DESKTOP_PILOT_UPDATE_PUBLIC_KEY:config.publicKey}});
  const generated=JSON.parse(readFileSync(join(dir,"pilot-macos-update-builder.json"),"utf8"));
  assert.deepEqual(generated.mac.target,[{target:"dmg",arch:["universal"]},{target:"zip",arch:["universal"]}]);
  assert.equal(generated.extraMetadata.adminervaMacUpdateEnabled,true);
  assert.ok(generated.files.includes("desktop-pilot-update-contract.cjs"));
  assert.ok(!pkg.build.files.includes("macos-pilot-update.cjs"));
 }finally{await rm(dir,{recursive:true,force:true});}
});
