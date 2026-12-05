import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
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
 assert.match(workflow,/Signing certificate required/);
 assert.match(workflow,/Windows signing credentials are required/);
});


test("signed pilot can build Windows independently without relaxing main-only publisher gates",()=>{
 assert.match(workflow,/platform:\s*\n\s*description:[^\n]+\n\s*type: choice/);
 assert.match(workflow,/default: windows/);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main' && \(inputs\.platform == 'windows' \|\| inputs\.platform == 'both'\)/);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main' && \(inputs\.platform == 'macos' \|\| inputs\.platform == 'both'\)/);
});
