import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const verifier=fileURLToPath(new URL("../scripts/verify-android-pilot-apk.sh",import.meta.url));
const valid="package: name='io.adminerva.mobile.schoolpilot' versionCode='200' versionName='0.2.0'";
const internet="uses-permission: name='android.permission.INTERNET'";
function inspect({badging=valid,permissions=internet,version="0.2.0",updates="false",fail=false,packageId}={}){
 const dir=mkdtempSync(path.join(tmpdir(),"adminerva-apk-verifier-"));
 try{
  const aapt=path.join(dir,"aapt"),apk=path.join(dir,"fixture.apk");
  writeFileSync(apk,"synthetic only");
  writeFileSync(aapt,'#!/usr/bin/env bash\nset -eu\nif [[ "$FIXTURE_FAIL" == true ]]; then exit 9; fi\ncase "$2" in badging) printf "%s\\n" "$FIXTURE_BADGING";; permissions) printf "%s\\n" "$FIXTURE_PERMISSIONS";; *) exit 2;; esac\n',{mode:0o700});
  return spawnSync("bash",[verifier,aapt,apk,version,updates,...(packageId?[packageId]:[])],{encoding:"utf8",env:{...process.env,FIXTURE_BADGING:badging,FIXTURE_PERMISSIONS:permissions,FIXTURE_FAIL:String(fail)}});
 }finally{rmSync(dir,{recursive:true,force:true});}
}
test("APK verifier accepts exact school release identity",()=>assert.equal(inspect().status,0));
test("APK verifier rejects preview package, version mismatch, debug build and failed inspection",()=>{
 for(const fixture of [
  {badging:valid.replace("io.adminerva.mobile.schoolpilot","io.adminerva.preview")},
  {badging:valid.replace("versionCode='200'","versionCode='201'")},
  {badging:valid+"\napplication-debuggable"},
  {version:"0.02.0"}, {updates:"yes"},{fail:true}
 ])assert.notEqual(inspect(fixture).status,0,JSON.stringify(fixture));
});
test("first-install release rejects updater permission; explicit updater path permits it",()=>{
 const permissions=internet+"\nuses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'";
 assert.notEqual(inspect({permissions}).status,0);
 assert.equal(inspect({permissions,updates:"true"}).status,0);
});

test("APK verifier rejects missing internet permission",()=>assert.notEqual(inspect({permissions:""}).status,0));

test("production identity is explicit and cannot use pilot updater",()=>{
 const badging=valid.replace("io.adminerva.mobile.schoolpilot","io.adminerva.mobile");
 assert.equal(inspect({badging,packageId:"io.adminerva.mobile"}).status,0);
 assert.notEqual(inspect({badging}).status,0);
 assert.notEqual(inspect({badging,packageId:"io.adminerva.mobile",updates:"true"}).status,0);
});
