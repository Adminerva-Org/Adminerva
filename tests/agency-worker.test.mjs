import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {inspectCheckout,callWorker,prepareWorkspace} from "../scripts/agency-worker.mjs";
test("real local checkout observation is read-only and reports only allowlisted data",()=>{
 const dir=mkdtempSync(join(tmpdir(),"adminerva-preflight-"));
 const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
 try{
  git("init","-b","main");git("config","user.email","test@example.test");git("config","user.name","Fixture");
  writeFileSync(join(dir,"sample.txt"),"fixture");git("add","sample.txt");git("commit","-m","Fixture");git("remote","add","origin","https://github.com/Adminerva-Org/Adminerva.git");
  assert.equal(inspectCheckout(dir).outcome,"no_cached_main");const sha=git("rev-parse","HEAD");git("update-ref","refs/remotes/origin/main",sha);
  const ready=inspectCheckout(dir);assert.equal(ready.outcome,"ready");assert.equal(ready.headSha,sha);assert.equal(ready.cachedMainSha,sha);assert.equal(ready.clean,true);
  writeFileSync(join(dir,"secret-local.txt"),"do not transmit");const dirty=inspectCheckout(dir);assert.equal(dirty.outcome,"dirty_checkout");assert.ok(!JSON.stringify(dirty).includes("secret-local"));
  git("config","filter.example.clean","never invoke");assert.equal(inspectCheckout(dir).outcome,"unsupported_git_config");
  git("remote","set-url","origin","https://example.test/private");assert.equal(inspectCheckout(dir).outcome,"wrong_repository");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test("transport uses fixed destination and does not forward provider or Firebase credentials",async()=>{
 const output=await callWorker({action:"claim",credential:"test-only"},{fetchImpl:async(url,options)=>{
  assert.equal(url,"https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/platformAgencyWorker");assert.equal(options.redirect,"error");assert.equal(options.headers.Authorization,undefined);
  assert.deepEqual(JSON.parse(options.body),{data:{action:"claim",credential:"test-only"}});
  return {ok:true,json:async()=>({result:{state:"claimed"}})};
 }});assert.equal(output.state,"claimed");
 await assert.rejects(callWorker({action:"claim"},{fetchImpl:async()=>({ok:false,json:async()=>({error:{message:"private"}})})}),/rejected or unavailable/);
});

test("isolated checkout uses pinned cached main, no remote or shared object store, and leaves source untouched",()=>{
 const root=mkdtempSync(join(tmpdir(),"agency-isolation-")),source=join(root,"source");
 const git=(cwd,...args)=>execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
 try{
  git(root,"init","-b","main",source);git(source,"config","user.email","test@example.test");git(source,"config","user.name","Fixture");
  writeFileSync(join(source,"sample.txt"),"fixture");git(source,"add","sample.txt");git(source,"commit","-m","Fixture");git(source,"remote","add","origin","https://github.com/Adminerva-Org/Adminerva.git");
  const sha=git(source,"rev-parse","HEAD");git(source,"update-ref","refs/remotes/origin/main",sha);
  assert.equal(prepareWorkspace(source,"a".repeat(40),{tempRoot:root}).receipt.outcome,"base_mismatch");
  const result=prepareWorkspace(source,sha,{tempRoot:root});assert.equal(result.receipt.outcome,"prepared");assert.equal(git(result.workspace,"rev-parse","HEAD"),sha);assert.equal(git(result.workspace,"remote"),"");assert.equal(git(result.workspace,"rev-parse","--git-common-dir"),".git");
  writeFileSync(join(result.workspace,"sample.txt"),"changed");assert.equal(git(source,"status","--porcelain"),"");assert.equal(git(source,"rev-parse","HEAD"),sha);
 }finally{rmSync(root,{recursive:true,force:true});}
});
