import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
test("isolated host permits required exact CheerpJ CDN frame and stylesheet without allowing arbitrary frames",()=>{
 const headers=readFileSync(new URL("../experiments/cheerpj-console/_headers",import.meta.url),"utf8");
 const policy=headers.split("\n").find(line=>line.includes("Content-Security-Policy:")).split("Content-Security-Policy:")[1];
 const d=Object.fromEntries(policy.trim().split(";").map(s=>s.trim().split(/\s+/)).map(([name,...values])=>[name,values]));
 assert.deepEqual(d["default-src"],["'none'"]);assert.deepEqual(d["frame-src"],["https://cjrtnc.leaningtech.com"]);assert.deepEqual(d["style-src"],["'self'","'unsafe-inline'","https://cjrtnc.leaningtech.com"]);assert.deepEqual(d["form-action"],["'none'"]);assert.deepEqual(d["object-src"],["'none'"]);assert.deepEqual(d["frame-ancestors"],["https://adminerva-org.github.io","http://localhost:8080"]);assert.ok(!d["connect-src"].includes("*"));
});
