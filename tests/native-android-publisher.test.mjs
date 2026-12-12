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
 assert.equal(check("report","Signer #1 certificate SHA-256 digest: "+digest+"\r\n").stdout.trim(),digest);
 for(const report of ["Signer #1 certificate SHA-256 digest: "+"cd".repeat(32),"Signer #2 certificate SHA-256 digest: "+digest,"Signer #1 certificate SHA-256 digest: "+digest+"\nSigner #2 certificate SHA-256 digest: "+digest,"missing"])assert.notEqual(check("report",report).status,0);
 assert.notEqual(check("digest",digest,"invalid").status,0);
});
