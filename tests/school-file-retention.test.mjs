import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createSchoolFileRetentionJob,safePath}=require("../functions/school-file-retention.js");
const id="a".repeat(32),schoolId="school-a",reportId="report-a",uploaderUid="owner-a";
const path="schools/"+schoolId+"/support/"+reportId+"/"+uploaderUid+"/"+id;
const docPath="schools/"+schoolId+"/support_reports/"+reportId+"/attachments/"+id;
const ts=n=>({toMillis:()=>n});
function fixture({state="pending",storedGeneration,mutateBeforeClaim,failDelete=false,failFinish=false}={}){
 let row={schoolId,reportId,uploaderUid,attachmentId:id,storagePath:path,state,revision:state==="active"?2:1,
   expiresAt:ts(100),size:12,contentType:"image/png",...(storedGeneration?{storageGeneration:storedGeneration}:{})};
 let object={name:path,generation:"12345",size:"12",contentType:"image/png",metadata:{schoolId,reportId,ownerUid:uploaderUid,fileId:id,kind:"support_attachment"}};
 const audit=[],deletes=[];let txCount=0;
 const ref={path:docPath},snapshot=()=>{const value=row;return {id,ref,exists:!!value,data:()=>value};};
 const db={collectionGroup(name){assert.equal(name,"attachments");return {where:()=>({limit:n=>{assert.equal(n,100);return {get:async()=>({docs:[snapshot()]})};}})};},
   collection:name=>({doc:()=>({path:name+"/audit"})}),
   async runTransaction(fn){
    txCount++;
    if(txCount===1&&mutateBeforeClaim)row=mutateBeforeClaim(row);
    if(txCount===2&&failFinish)throw Error("commit failed");
    const changes=[],writes=[];
    const result=await fn({get:async()=>snapshot(),update:(_ref,value)=>changes.push(value),create:(_ref,value)=>writes.push(value)});
    for(const change of changes)row={...row,...change};
    audit.push(...writes);return result;
   }};
 const bucket=()=>({file:p=>{assert.equal(p,path);return {getMetadata:async()=>{if(!object)throw Object.assign(Error("missing"),{code:404});return [object];},
  delete:async opts=>{assert.equal(row.state,"expiring");assert.equal(opts.ifGenerationMatch,"12345");deletes.push(opts);
   if(failDelete)throw Object.assign(Error("changed"),{code:412});object=null;}};}});
 const run=createSchoolFileRetentionJob({db,bucket,Timestamp:{now:()=>ts(200)},FieldValue:{serverTimestamp:()=>ts(200)}});
 return {run,row:()=>row,audit,deletes,replaceObject:()=>{object={...object,generation:"67890"};},removeObject:()=>{object=null;}};
}
test("attachment expiry claims exact record before conditional storage deletion",async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{examined:1,expired:1,skipped:0,failed:0,truncated:false});
 assert.equal(f.row().state,"expired");assert.equal(f.audit.length,1);assert.equal(f.deletes.length,1);
});
test("renewed reservation or finalization wins before cleanup claim",async()=>{
 const f=fixture({mutateBeforeClaim:r=>({...r,state:"active",revision:2,expiresAt:ts(1000),storageGeneration:"12345"})});
 assert.equal((await f.run()).skipped,1);assert.equal(f.deletes.length,0);assert.equal(f.row().state,"active");
});
test("generation conflicts and uncertain finalization never report expired",async()=>{
 const changed=fixture({failDelete:true});assert.equal((await changed.run()).failed,1);assert.equal(changed.row().state,"expiring");assert.equal(changed.audit.length,0);
 const retry=fixture({failFinish:true});assert.equal((await retry.run()).failed,1);assert.equal(retry.row().state,"expiring");
 assert.equal((await retry.run()).expired,1);assert.equal(retry.deletes.length,1);assert.equal(retry.audit.length,1);
});
test("active legacy or mismatched storage generation is not deleted",async()=>{
 for(const options of [{state:"active"},{state:"active",storedGeneration:"67890"}]){
  const f=fixture(options);assert.equal((await f.run()).skipped,1);assert.equal(f.deletes.length,0);assert.equal(f.row().state,"active");
 }
});
test("attachment path must bind the exact school, report and record",()=>{
 const row=fixture().row();
 assert.equal(safePath(row,{id,ref:{path:docPath}}),path);
 assert.equal(safePath(row,{id,ref:{path:docPath.replace("school-a","school-b")}}),null);
 assert.equal(safePath(row,{id,ref:{path:"unrelated/one/attachments/"+id}}),null);
});

test("missing pending object remains eligible rather than certifying absence",async()=>{
 const f=fixture();f.removeObject();
 assert.equal((await f.run()).skipped,1);assert.equal(f.row().state,"pending");
 assert.equal(f.deletes.length,0);assert.equal(f.audit.length,0);
});
