import test from "node:test";
import assert from "node:assert/strict";
import {checkStoreVersion as check} from "../scripts/check-store-version.mjs";
const gradle=code=>"defaultConfig {\n    versionCode "+code+"\n    versionName \"0.2.0\"\n}";
const pkg=version=>JSON.stringify({version});
test("Play accepts first and increasing staged codes only",()=>{
  assert.equal(check("play","0",gradle(200)),"200");
  assert.equal(check("play","199",gradle(200)),"200");
  for(const floor of ["200","201","","001","-1","2e2","2100000001"]) assert.throws(()=>check("play",floor,gradle(200)));
  for(const candidate of [gradle(0),gradle(2100000001),gradle(200)+"\nversionCode 201","versionCode unknown"]) assert.throws(()=>check("play","0",candidate));
});
test("MSIX compares four numeric components and preserves the reserved revision",()=>{
  assert.equal(check("windows","0.0.0.0",pkg("0.2.0")),"0.2.0.0");
  assert.equal(check("windows","0.9.99.0",pkg("0.10.0")),"0.10.0.0");
  for(const floor of ["0.2.0.0","0.2.1.0","0.2.0.1","0.2.0","","0.65536.0.0","0.02.0.0"]) assert.throws(()=>check("windows",floor,pkg("0.2.0")));
  for(const version of ["0.0.0","0.2.0-beta","0.2.65536","0.2.0.1",null]) assert.throws(()=>check("windows","0.0.0.0",pkg(version)));
});
test("unknown platform cannot bypass the gate",()=>assert.throws(()=>check("other","0",gradle(200))));
