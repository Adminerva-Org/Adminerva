import {readFileSync} from "node:fs";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {createRequire} from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
const require=createRequire(import.meta.url);
const {parseTrust,verifyDescriptor,validateUpdaterInfo,verifyBytes,runWindowsPilotUpdate}=require("../apps/desktop/windows-pilot-update.cjs");
const {configure}=require("../apps/desktop/configure-windows-pilot-update.cjs");
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const trustData={schema:1,publicKey:publicKey.export({type:"spki",format:"pem"}),publisherSha256:"a".repeat(64)};
const trust=parseTrust(trustData),now=Date.now();
const data=Buffer.from("synthetic NSIS bytes");
const filename="Adminerva-School-Pilot-0.3.0-win-x64.exe";
const descriptor={schema:1,channel:"restricted-pilot",appId:"io.adminerva.desktop.schoolpilot",platform:"windows",arch:"x64",version:"0.3.0",filename,url:"https://github.com/Adminerva-Org/Adminerva/releases/download/desktop-pilot-v0.3.0/"+filename,bytes:data.length,sha512:createHash("sha512").update(data).digest("base64"),issuedAtMs:now-1000,expiresAtMs:now+60000};
function verified(value=descriptor){const bytes=Buffer.from(JSON.stringify(value));return verifyDescriptor(bytes,sign(null,bytes,privateKey),trust,{now});}
const row=verified();
const info={version:row.version,path:row.filename,sha512:row.sha512,files:[{url:row.filename,size:row.bytes,sha512:row.sha512}]};
test("signed pilot descriptor rejects wrong signature, scope, expiry, host and installer identity",()=>{
 assert.equal(row.version,"0.3.0");
 const bytes=Buffer.from(JSON.stringify(descriptor));
 assert.throws(()=>verifyDescriptor(bytes,sign(null,bytes,generateKeyPairSync("ed25519").privateKey),trust,{now}));
 for(const patch of [{channel:"official-release"},{appId:"wrong"},{platform:"macos"},{arch:"arm64"},{expiresAtMs:now-1},{url:"https://evil.example/test.exe"},{filename:"different.exe"},{sha512:"bad"},{bytes:999999999}])assert.throws(()=>verified({...descriptor,...patch}));
 assert.throws(()=>parseTrust({...trustData,publicKey:"bad"}));
});
test("updater manifest must describe exactly the signed full installer",()=>{
 validateUpdaterInfo(info,row);
 for(const patch of [{version:"0.2.0"},{path:"other.exe"},{sha512:"wrong"},{packages:{}},{files:[{...info.files[0],url:"https://evil.example/installer.exe"}]},{files:[{...info.files[0],size:1}]},{files:[...info.files,...info.files]}])assert.throws(()=>validateUpdaterInfo({...info,...patch},row));
});
test("exact downloaded bytes must match the signed asset",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"native-update-test-"));
 try{
  const file=join(dir,filename);await writeFile(file,data);await verifyBytes(file,row);
  await writeFile(file,Buffer.alloc(data.length,1));await assert.rejects(verifyBytes(file,row),/checksum/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
function fixture(overrides={}){
 const calls=[];let state="ready";
 const updater={on(){},async checkForUpdates(){calls.push("check");return {updateInfo:info};},
  async downloadUpdate(){calls.push("download");return ["fixture.exe"];},
  quitAndInstall(silent,relaunch){assert.equal(silent,true);assert.equal(relaunch,true);calls.push("install");}};
 const args={currentVersion:"0.2.0",trust,fetchRelease:async()=>row,createUpdater:()=>updater,readiness:()=>state,confirmDownload:async()=>true,confirmInstall:async()=>true,verifyAsset:async()=>calls.push("hash"),verifyPublisher:async()=>calls.push("publisher"),now:()=>now,...overrides};
 return {args,calls,updater,setState:value=>state=value};
}
test("update is downloaded and installed only after both approvals and independent verification",async()=>{
 const f=fixture();
 assert.equal((await runWindowsPilotUpdate(f.args)).state,"install-requested");
 assert.deepEqual(f.calls,["check","download","hash","publisher","hash","publisher","install"]);
 assert.equal(f.updater.autoDownload,false);assert.equal(f.updater.autoInstallOnAppQuit,false);assert.equal(f.updater.allowDowngrade,false);
});
test("active schoolwork, downgrade, refusal, bad publisher and last-minute recovery window prevent installation",async()=>{
 const a=fixture();a.setState("school-session");assert.equal((await runWindowsPilotUpdate(a.args)).state,"blocked");assert.deepEqual(a.calls,[]);
 const b=fixture({currentVersion:"0.4.0"});assert.equal((await runWindowsPilotUpdate(b.args)).state,"current");assert.deepEqual(b.calls,[]);
 const c=fixture({confirmDownload:async()=>false});assert.equal((await runWindowsPilotUpdate(c.args)).state,"declined");assert.deepEqual(c.calls,[]);
 const d=fixture({verifyPublisher:async()=>{throw Error("publisher mismatch");}});await assert.rejects(runWindowsPilotUpdate(d.args),/publisher mismatch/);assert.ok(!d.calls.includes("install"));
 const e=fixture();e.args.confirmInstall=async()=>{e.setState("recovery-window");return true;};assert.equal((await runWindowsPilotUpdate(e.args)).state,"blocked");assert.ok(!e.calls.includes("install"));
 const f=fixture({confirmInstall:async()=>false});assert.equal((await runWindowsPilotUpdate(f.args)).state,"declined");assert.ok(!f.calls.includes("install"));
});
test("build-time trust and dependency are isolated from the public preview",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"native-build-test-"));
 try{
  const config=JSON.parse(readFileSync("apps/desktop/pilot-builder.json","utf8"));
  const pkg=JSON.parse(readFileSync("apps/desktop/package.json","utf8"));
  assert.ok(!pkg.build.files.includes("windows-pilot-update.cjs"));
  assert.equal(pkg.dependencies?.["electron-updater"],undefined);
  await writeFile(join(dir,"pilot-builder.json"),JSON.stringify(config));
  await writeFile(join(dir,"package.json"),JSON.stringify({...pkg,dependencies:{"electron-updater":"6.8.11"}}));
  assert.throws(()=>configure({directory:dir,env:{}}));
  configure({directory:dir,env:{DESKTOP_WINDOWS_PUBLISHER_NAME:"Synthetic publisher",DESKTOP_WINDOWS_CERT_SHA256:trustData.publisherSha256,DESKTOP_PILOT_UPDATE_PUBLIC_KEY:trustData.publicKey}});
  const generated=JSON.parse(readFileSync(join(dir,"pilot-windows-update-builder.json"),"utf8"));
  assert.equal(generated.extraMetadata.adminervaWindowsUpdateEnabled,true);
  assert.equal(generated.win.verifyUpdateCodeSignature,true);
  assert.deepEqual(generated.win.signtoolOptions.publisherName,["Synthetic publisher"]);
  assert.ok(generated.files.includes("pilot-update-trust.json"));
  assert.equal(JSON.parse(readFileSync(join(dir,"package.json"),"utf8")).version,config.extraMetadata.version);
 }finally{await rm(dir,{recursive:true,force:true});}
});
