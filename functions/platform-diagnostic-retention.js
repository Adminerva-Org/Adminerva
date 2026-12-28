"use strict";
// Internal scheduler only. Preserve the existing server-owned diagnostic retention
// scope; no school records, preference documents, or other collections are deleted.
const ROOT="platform_account_diagnostics",CHECKPOINT="platform_operations/diagnostic_retention_cursor";
const UID=/^[A-Za-z0-9_-]{1,128}$/;
const validCursor=v=>v===null||typeof v==="string"&&v.length>0&&Buffer.byteLength(v,"utf8")<=1500&&!v.includes("/")&&![".",".."].includes(v)&&!/^__.*__$/.test(v);
function millis(v){
 const n=typeof v?.toMillis==="function"?v.toMillis():null;
 return typeof n==="number"&&Number.isFinite(n)&&n>0?n:null;
}
function cursorState(doc){
 if(!doc.exists)return {revision:0,afterAccountId:null};
 const d=doc.data();
 if(d?.schema!=="diagnostic_retention_cursor_v1"||!Number.isSafeInteger(d.revision)||d.revision<1||d.revision>=Number.MAX_SAFE_INTEGER-1||!validCursor(d.afterAccountId))throw Error("Diagnostic retention checkpoint requires review.");
 return {revision:d.revision,afterAccountId:d.afterAccountId};
}
const contention=e=>[5,9,"5","9","not-found","failed-precondition","NOT_FOUND","FAILED_PRECONDITION"].includes(e?.code);
function boundedInteger(v,min,max){return Number.isSafeInteger(v)&&v>=min&&v<=max;}
async function cleanupDiagnostics({db,Timestamp,now=Date.now,maxAccounts=50,maxPerAccount=200,maxAccountsPerRun=1000,maxCandidates=8000,maxRuntimeMs=240000}={}){
 // Internal bounds: retain the prior per-account/subcollection cap and leave
 // time for checkpointing before the existing 300-second scheduler timeout.
 if(!boundedInteger(maxAccounts,1,50)||!boundedInteger(maxPerAccount,1,200)||
 !boundedInteger(maxAccountsPerRun,1,1000)||!boundedInteger(maxCandidates,2*maxPerAccount,8000)||
 !boundedInteger(maxRuntimeMs,1,240000))throw Error("Invalid diagnostic retention scan bounds.");
 const cutoff=now();
 if(!Number.isSafeInteger(cutoff)||cutoff<=0)throw Error("Diagnostic retention clock unavailable.");
 const expiry=Timestamp.fromMillis(cutoff),checkpoint=db.doc(CHECKPOINT);
 const before=cursorState(await checkpoint.get());
 let after=before.afterAccountId,deleted=0,accountsScanned=0,candidatesExamined=0,changedOrMissing=0,unverified=0,reachedEnd=false;
 let truncated=after!==null;
 const inBudget=()=>{const at=now();return Number.isSafeInteger(at)&&at>=cutoff&&at-cutoff<maxRuntimeMs;};
 async function commit(records){
  const batch=db.batch();
  for(const row of records)batch.delete(row.ref,{lastUpdateTime:row.updateTime});
  await batch.commit();
 }
 async function remove(records){
  if(!records.length)return true;
  if(!inBudget())return false;
  try{await commit(records);deleted+=records.length;return true;}
  catch(error){if(!contention(error))throw error;}
  // A single renewed/deleted row can abort the entire batch. Retry only
  // against the original snapshot version, never an unconditional delete.
  for(let i=0;i<records.length;i+=10){
   if(!inBudget())return false;
   const group=records.slice(i,i+10);
   const results=await Promise.allSettled(group.map(row=>commit([row])));
   for(const result of results){
    if(result.status==="fulfilled")deleted++;
    else if(contention(result.reason)){changedOrMissing++;truncated=true;}
    else throw result.reason;
   }
  }
  return true;
 }
 scan:while(accountsScanned<maxAccountsPerRun&&inBudget()){
  const size=Math.min(maxAccounts,maxAccountsPerRun-accountsScanned);
  let q=db.collection(ROOT).orderBy("__name__").limit(size);
  if(after!==null)q=q.startAfter(after);
  const page=await q.get();
  if(!Array.isArray(page.docs)||page.docs.length>size)throw Error("Unexpected diagnostic account scan.");
  for(const account of page.docs){
   if(!inBudget()||maxCandidates-candidatesExamined<2*maxPerAccount)break scan;
   const id=account.id;
   if(id===null||!validCursor(id)||id===after||account.ref?.path!==ROOT+"/"+id)throw Error("Unexpected diagnostic account reference.");
   accountsScanned++;
   if(!UID.test(id)){unverified++;truncated=true;after=id;continue;}
   for(const sub of ["entries","daily_quotas"]){
    if(!inBudget())break scan;
    const parent=ROOT+"/"+id+"/"+sub;
    const records=await account.ref.collection(sub).where("expiresAt","<=",expiry).limit(maxPerAccount).get();
    if(!Array.isArray(records.docs)||records.docs.length>maxPerAccount)throw Error("Unexpected diagnostic expiry scan.");
    candidatesExamined+=records.docs.length;
    if(records.docs.length===maxPerAccount)truncated=true;
    const safe=[];
    for(const doc of records.docs){
     const expires=millis(doc.data()?.expiresAt);
     // The query is not itself deletion authority. Require the exact
     // collection path, actual timestamp and the snapshot's update version.
     if(!validCursor(doc.id)||doc.id===null||doc.ref?.path!==parent+"/"+doc.id||expires===null||expires>cutoff||millis(doc.updateTime)===null){
      unverified++;truncated=true;continue;
     }
     safe.push(doc);
    }
    if(!await remove(safe))break scan;
   }
   // Never advance past a partially processed account.
   after=id;
  }
  if(page.docs.length<size){reachedEnd=true;after=null;break;}
 }
 if(!reachedEnd)truncated=true;
 let checkpointConflict=false,checkpointAdvanced=false;
 if(after!==before.afterAccountId){
  checkpointAdvanced=await db.runTransaction(async tx=>{
   const current=cursorState(await tx.get(checkpoint));
   if(current.revision!==before.revision||current.afterAccountId!==before.afterAccountId)return false;
   tx.set(checkpoint,{schema:"diagnostic_retention_cursor_v1",revision:current.revision+1,afterAccountId:after});
   return true;
  });
  checkpointConflict=!checkpointAdvanced;
  if(checkpointConflict)truncated=true;
 }
 // Aggregate only: no account IDs, event payloads or cursor values in receipts.
 return {deleted,accountsScanned,candidatesExamined,changedOrMissing,unverified,truncated,reachedEnd,checkpointAdvanced,checkpointConflict};
}
module.exports={cleanupDiagnostics};
