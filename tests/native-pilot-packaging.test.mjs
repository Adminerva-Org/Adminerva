import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,writeFileSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const preview=require("../apps/desktop/package.json");
const pilot=require("../apps/desktop/pilot-builder.json");
const workflow=readFileSync(new URL("../.github/workflows/native-desktop-school-pilot.yml",import.meta.url),"utf8");
const main=readFileSync(new URL("../apps/desktop/main.cjs",import.meta.url),"utf8");
const publicWorkflow=readFileSync(new URL("../.github/workflows/native-public-preview-builds.yml",import.meta.url),"utf8");
const download=readFileSync(new URL("../downloads.html",import.meta.url),"utf8");
test("school pilot has its own identity, storage, signed package and no public updater",()=>{
 assert.notEqual(pilot.appId,preview.build.appId);
 assert.notEqual(pilot.productName,preview.build.productName);
 assert.notEqual(pilot.directories.output,preview.build.directories.output);
 assert.equal(preview.adminervaBuildChannel,undefined);
 assert.equal(pilot.extraMetadata.adminervaBuildChannel,"restricted-pilot");
 assert.equal(pilot.forceCodeSigning,true);
 assert.equal(pilot.win.signAndEditExecutable,true);
 assert.equal(pilot.mac.hardenedRuntime,true);
 assert.equal(pilot.mac.notarize,true);
 assert.equal(pilot.publish,null);
 for(const file of ["native-auth-protocol.cjs","native-handoff-client.cjs","preload-auth-dev.cjs","session-partition.cjs","desktop-badge.cjs"]){
  assert.ok(pilot.files.includes(file));
  assert.ok(!preview.build.files.includes(file));
 }
 assert.ok(main.includes('app.setPath("userData"'));
 assert.ok(main.includes('Adminerva Desktop School Pilot'));
 assert.ok(!publicWorkflow.includes("pilot-builder.json"));
 assert.ok(!download.includes("Signed-School-Pilot"));
});
test("pilot distribution cannot run from pull requests or bypass missing signatures",()=>{
 assert.match(workflow,/workflow_dispatch:/);
 assert.doesNotMatch(workflow,/pull_request:|push:|gh release|firebase deploy/);
 assert.equal((workflow.match(/github.ref == 'refs\/heads\/main'/g)||[]).length,2);
 assert.match(workflow,/environment: desktop-pilot-windows/);
 assert.match(workflow,/environment: desktop-pilot-macos/);
 assert.match(workflow,/Get-AuthenticodeSignature/);
 assert.match(workflow,/codesign --verify --deep --strict/);
 assert.match(workflow,/xcrun stapler validate/);
 assert.equal((workflow.match(/--publish never/g)||[]).length,2);
 assert.equal((workflow.match(/^  windows:$/gm)||[]).length,1);
 assert.equal((workflow.match(/^  macos:$/gm)||[]).length,1);
 assert.ok(workflow.includes("if ($expected -notmatch '^[a-f0-9]{64}$')"));
 assert.match(workflow,/Signing certificate required/);
 assert.match(workflow,/Windows signing credentials are required/);
});


test("signed pilot can build Windows independently without relaxing main-only publisher gates",()=>{
 assert.match(workflow,/platform:\s*\n\s*description:[^\n]+\n\s*type: choice/);
 assert.match(workflow,/default: windows/);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main' && \(inputs\.platform == 'windows' \|\| inputs\.platform == 'both'\)/);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main' && \(inputs\.platform == 'macos' \|\| inputs\.platform == 'both'\)/);
});


test("signed first-install configuration preserves pilot identity and excludes updater",()=>{
 const {configure}=require("../apps/desktop/configure-pilot-install.cjs");
 for(const [platform,env] of [["windows",{DESKTOP_WINDOWS_CERT_SHA256:"a".repeat(64),DESKTOP_WINDOWS_PUBLISHER_NAME:"Synthetic publisher"}],["macos",{APPLE_TEAM_ID:"ABCDE12345"}]]){
  const dir=mkdtempSync(join(tmpdir(),"native-first-install-"));
  try{
   writeFileSync(join(dir,"pilot-builder.json"),JSON.stringify(pilot));
   writeFileSync(join(dir,"package.json"),JSON.stringify(preview));
   assert.throws(()=>configure({directory:dir,platform,env:{}}));
   assert.throws(()=>configure({directory:dir,platform,env:{...env,DESKTOP_PILOT_UPDATE_PUBLIC_KEY:"unexpected"}}));
   const cfg=configure({directory:dir,platform,env});
   assert.equal(cfg.appId,pilot.appId);assert.equal(cfg.productName,pilot.productName);assert.equal(cfg.forceCodeSigning,true);
   assert.equal(cfg.publish,null);assert.deepEqual(cfg.files,pilot.files);assert.deepEqual(cfg.extraMetadata,pilot.extraMetadata);
   assert.equal(JSON.parse(readFileSync(join(dir,"package.json"),"utf8")).version,pilot.extraMetadata.version);
   assert.equal(existsSync(join(dir,"pilot-update-trust.json")),false);
   if(platform==="macos")assert.deepEqual(cfg.mac.target,[{target:"dmg",arch:["universal"]}]);
   else assert.deepEqual(cfg.win.signtoolOptions.publisherName,["Synthetic publisher"]);
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
 assert.match(workflow,/enable_in_app_updates:[\s\S]{0,180}default: false/);
 assert.ok(workflow.includes("!inputs.enable_in_app_updates || vars.DESKTOP_PILOT_UPDATE_PUBLIC_KEY != ''"));
 assert.match(workflow,/node configure-pilot-install\.cjs windows/);
 assert.match(workflow,/node configure-pilot-install\.cjs macos/);
 assert.match(workflow,/hdiutil attach -readonly -nobrowse/);
 assert.match(workflow,/verify_bundle "\$mount\/Adminerva Desktop School Pilot\.app"/);
 assert.match(workflow,/Installer publisher mismatch/);
});


test("all native packaging workflows generate icons from the same canonical brand badge",()=>{
 const script=readFileSync(new URL("../scripts/generate-native-icons.py",import.meta.url),"utf8");
 assert.match(script,/assets\/adminerva-brand-badge-192\.png/);
 assert.match(script,/Adminerva-AppIcon\.png/);assert.match(script,/ic_launcher_foreground\.png/);
 for(const cfg of [preview.build,pilot]){assert.equal(cfg.win.icon,"build/icon.ico");assert.equal(cfg.mac.icon,"build/icon.icns");assert.equal(cfg.nsis.installerIcon,"build/icon.ico");}
 for(const name of ["native-public-preview-builds","native-mobile-engineering-host","native-desktop-school-pilot","native-android-school-pilot","native-ios-school-pilot"]){
  const wf=readFileSync(new URL("../.github/workflows/"+name+".yml",import.meta.url),"utf8");
  assert.match(wf,/Pillow==11\.3\.0/);assert.match(wf,/generate-native-icons\.py/);
 }
});


test("Store staging remains separate, uses the canonical school shell and cannot include direct updater trust",()=>{
 const {configure}=require("../apps/desktop/configure-store-staging.cjs");
 const dir=mkdtempSync(join(tmpdir(),"store-stage-"));
 try{
  writeFileSync(join(dir,"pilot-builder.json"),JSON.stringify(pilot));
  writeFileSync(join(dir,"package.json"),JSON.stringify(preview));
  const cfg=configure({directory:dir});
  assert.equal(cfg.appId,pilot.appId);
  assert.equal(cfg.extraMetadata.adminervaBuildChannel,"restricted-pilot");
  assert.equal(cfg.extraMetadata.adminervaStoreManagedUpdates,true);
  assert.equal(cfg.forceCodeSigning,false);assert.equal(cfg.publish,null);assert.equal(cfg.win.target,"dir");
  assert.deepEqual(cfg.files,pilot.files);assert.equal(cfg.nsis,undefined);
  assert.equal(pilot.forceCodeSigning,true);
 }finally{rmSync(dir,{recursive:true,force:true});}
 const msix=readFileSync(new URL("../.github/workflows/native-windows-store-msix.yml",import.meta.url),"utf8");
 const manifest=readFileSync(new URL("../scripts/prepare-windows-store-msix.py",import.meta.url),"utf8");
 assert.match(msix,/ADMINERVA_STORE_IDENTITY_APPROVED/);assert.match(msix,/windows-store-submission/);
 assert.match(msix,/Remove-Item \$out/);
 assert.match(manifest,/runFullTrust/);assert.match(manifest,/Synthetic identity cannot be used/);
 assert.doesNotMatch(manifest,/ManilaCathedralSchool|9NDT8X30R4Z3/);
 const play=readFileSync(new URL("../.github/workflows/native-google-play-aab.yml",import.meta.url),"utf8");
 assert.match(play,/bundleRelease/);assert.match(play,/unset ANDROID_PILOT_UPDATE_PUBLIC_KEY ANDROID_PILOT_CERT_SHA256/);
 assert.match(play,/PLAY_UPLOAD_CERT_SHA256/);assert.match(play,/jarsigner/);assert.match(play,/REQUEST_INSTALL_PACKAGES/);
 assert.match(play,/github.event_name == 'workflow_dispatch' && github.ref == 'refs\/heads\/main'/);
});


test("Windows and Android direct pilot artifacts include verified identity and restricted build evidence",()=>{
 const android=readFileSync(new URL("../.github/workflows/native-android-school-pilot.yml",import.meta.url),"utf8");
 assert.match(workflow,/win-unpacked\/Adminerva Desktop School Pilot\.exe/);
 assert.match(workflow,/foreach \(\$file in @\(\$files\[0\], \$appExe\)\)/);
 assert.match(workflow,/create-native-candidate-receipt\.mjs windows/);
 assert.match(workflow,/CANDIDATE-RECEIPT\.json/);
 assert.match(android,/apksigner|apksigner/);
 assert.match(android,/dump badging/);
 assert.match(android,/io\.adminerva\.mobile\.schoolpilot/);
 assert.match(android,/create-native-candidate-receipt\.mjs android/);
 assert.doesNotMatch(android,/gh release|firebase deploy/);
});
