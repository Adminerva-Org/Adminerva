"use strict";
/** Existing attachment lifecycle: claim expiry before touching Storage, then
 * finalize only the same claim. No policy changes or new collection. */
const segment=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const generation=v=>typeof v==="string"&&/^[1-9][0-9]{0,24}$/.test(v);
const millis=v=>typeof v?.toMillis==="function"?v.toMillis():null;
function safePath(data,doc){
 if(!data)return null;
 const {schoolId,reportId,attachmentId:fileId,uploaderUid}=data;
 if(![schoolId,reportId,uploaderUid].every(segment)||typeof fileId!=="string"||!/^[a-f0-9]{32,64}$/.test(fileId))return null;
 if(doc?.id!==fileId||doc.ref?.path!=="schools/"+schoolId+"/support_reports/"+reportId+"/attachments/"+fileId)return null;
 const expected="schools/"+schoolId+"/support/"+reportId+"/"+uploaderUid+"/"+fileId;
 return data.storagePath===expected?expected:null;
}
function metadataMatches(row,path,metadata){
 const m=metadata?.metadata||{};
 return metadata?.name===path&&generation(metadata.generation)&&
  m.schoolId===row.schoolId&&m.reportId===row.reportId&&m.ownerUid===row.uploaderUid&&
  m.fileId===row.attachmentId&&m.kind==="support_attachment"&&
  metadata.contentType===row.contentType&&Number(metadata.size)===row.size;
}
function eligible(row,doc,cutoff){
 const at=millis(row?.expiresAt);
 return safePath(row,doc)&&["pending","active","expiring"].includes(row.state)&&
  Number.isSafeInteger(row.revision)&&row.revision>=1&&row.revision<Number.MAX_SAFE_INTEGER-1&&
  Number.isFinite(at)&&at>0&&at<=cutoff;
}
function createSchoolFileRetentionJob({db,bucket,Timestamp,FieldValue}){
 return async ()=>{
  const now=Timestamp.now(),cutoff=millis(now);
  if(!Number.isFinite(cutoff)||cutoff<=0)throw Error("Attachment retention clock unavailable.");
  const snapshot=await db.collectionGroup("attachments").where("expiresAt","<=",now).limit(100).get();
  let expired=0,skipped=0,failed=0;
  for(const doc of snapshot.docs){
   const data=doc.data(),path=safePath(data,doc);
   if(!eligible(data,doc,cutoff)){skipped++;continue;}
   try{
    const file=bucket().file(path);
    let metadata=null;
    try{[metadata]=await file.getMetadata();if(!metadata)throw Error("Storage metadata unavailable.");}
    catch(error){if(Number(error?.code)!==404)throw error;}
    // An absent pending upload is not proof that a late upload cannot arrive.
    // Leave it eligible for a later sweep until Storage admission is verified.
    if(!metadata&&data.state==="pending"){skipped++;continue;}
    const observed=metadata?.generation??null;
    if(metadata&&!metadataMatches(data,path,metadata)){skipped++;continue;}
    // Active legacy records without a stored generation cannot authorize
    // physical deletion; a missing object may still be recorded as absent.
    if(metadata&&data.state==="active"&&!generation(data.storageGeneration)){skipped++;continue;}
    if(metadata&&data.state==="active"&&observed!==data.storageGeneration){skipped++;continue;}
    if(data.state==="expiring"&&(!["active","pending"].includes(data.retentionFromState)||
      !(data.retentionGeneration===null||generation(data.retentionGeneration))||
      (metadata&&observed!==data.retentionGeneration))){skipped++;continue;}
    const claim=await db.runTransaction(async tx=>{
     const current=await tx.get(doc.ref),row=current.data();
     if(!current.exists||!eligible(row,current,cutoff)||safePath(row,current)!==path||
       row.revision!==data.revision||row.state!==data.state||millis(row.expiresAt)!==millis(data.expiresAt)||
       row.storageGeneration!==data.storageGeneration)return null;
     if(row.state==="expiring"){
      if(row.retentionFromState!==data.retentionFromState||row.retentionGeneration!==data.retentionGeneration)return null;
      return {revision:row.revision,from:row.retentionFromState,generation:row.retentionGeneration};
     }
     const claim={revision:row.revision+1,from:row.state,generation:observed};
     tx.update(doc.ref,{state:"expiring",revision:claim.revision,retentionFromState:claim.from,
       retentionGeneration:claim.generation,updatedAt:FieldValue.serverTimestamp()});
     return claim;
    });
    if(!claim){skipped++;continue;}
    // Generation precondition prevents deleting a replacement object. Do not
    // fall back to an unconditional delete after a conflict.
    if(metadata)await file.delete({ifGenerationMatch:claim.generation,ignoreNotFound:true});
    const committed=await db.runTransaction(async tx=>{
     const current=await tx.get(doc.ref),row=current.data();
     if(!current.exists||!eligible(row,current,cutoff)||safePath(row,current)!==path||
       row.state!=="expiring"||row.revision!==claim.revision||
       row.retentionFromState!==claim.from||row.retentionGeneration!==claim.generation)return false;
     const auditRef=db.collection("schools/"+row.schoolId+"/file_audit").doc(),stamp=FieldValue.serverTimestamp();
     tx.update(doc.ref,{state:"expired",expiredAt:stamp,updatedAt:stamp,revision:row.revision+1});
     tx.create(auditRef,{schoolId:row.schoolId,reportId:row.reportId,attachmentId:row.attachmentId,
       actorUid:"system",action:claim.from==="pending"?"support_attachment_reservation_expired":"support_attachment_retention_expired",
       storagePath:path,createdAt:stamp});
     return true;
    });
    if(committed)expired++;else skipped++;
   }catch(error){
    failed++;
    // Never emit account, report, object path or provider error payload.
    console.warn("School file retention cleanup failed");
   }
  }
  return {examined:snapshot.docs.length,expired,skipped,failed,truncated:snapshot.docs.length===100||skipped>0||failed>0};
 };
}
module.exports={safePath,createSchoolFileRetentionJob};
