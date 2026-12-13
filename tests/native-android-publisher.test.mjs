import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const script=fileURLToPath(new URL("../scripts/verify-android-publisher.sh",import.meta.url)),digest="ab".repeat(32);
function check(mode,input,expected=digest){
 const dir=mkdtempSync(join(tmpdir(),"adminerva-publisher-"));
 try{const file=join(dir,"report");writeFileSync(file,input);return spawnSync("bash",[script,mode,file,expected],{encoding:"utf8"});}finally{rmSync(dir,{recursive:true,force:true});}
}
test("publisher digest verifier normalizes formatting but never accepts another certificate",()=>{
 assert.equal(check("digest",digest.toUpperCase().match(/../g).join(":")+"\r\n").status,0);
 assert.equal(check("digest",digest+"\r\n").stdout.trim(),digest);
 for(const bad of ["cd".repeat(32),"missing",digest+"\n"+digest])assert.notEqual(check("digest",bad).status,0);
 assert.notEqual(check("report",digest).status,0);
 assert.notEqual(check("digest",digest,"invalid").status,0);
});
