"use strict";

const {createHash}=require("node:crypto");
const {Worker}=require("node:worker_threads");
const {join}=require("node:path");
const SANITIZER="jpeg-js-0.4.4-v1";
let activeWorkers=0;
const {TenantAccessError}=require("./tenant-access.js");
const MAX_BYTES=128*1024, MAX_ASSETS=30;
const DIGEST=/^[a-f0-9]{64}$/;
const MEDIA_ACTIONS=new Set(["display_media_list","display_media_get","display_media_create","display_media_review","display_media_retire"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};

// Structural intake only: one baseline JPEG scan, bounded dimensions, no
// metadata except JFIF. Decoding/re-encoding is still required before delivery.
function posterImage(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="base64,mime"||
   value.mime!=="image/jpeg"||typeof value.base64!=="string"||value.base64.length>Math.ceil(MAX_BYTES/3)*4||
   !/^[A-Za-z0-9+/]+={0,2}$/.test(value.base64))return null;
 const bytes=Buffer.from(value.base64,"base64");
 if(bytes.length<16||bytes.length>MAX_BYTES||bytes.toString("base64")!==value.base64||
    bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)return null;
 let offset=2,width=0,height=0,components=0,quant=false,huffman=false,app=false;
 while(offset+4<=bytes.length){
   if(bytes[offset++]!==255)return null;
   while(bytes[offset]===255)offset++;
   const marker=bytes[offset++];
   if(![224,219,196,192,221,218].includes(marker)||offset+2>bytes.length)return null;
   const len=bytes.readUInt16BE(offset),end=offset+len;
   if(len<2||end>bytes.length-2)return null;
   if(marker===224){
     if(app||len!==16||bytes.toString("ascii",offset+2,offset+7)!=="JFIF\0"||bytes[offset+14]!==0||bytes[offset+15]!==0)return null;
     app=true;
   }
   if(marker===219){if(len<67)return null;quant=true;}
   if(marker===196){if(len<19)return null;huffman=true;}
   if(marker===221&&len!==4)return null;
   if(marker===192){
     if(width||height||len<11||bytes[offset+2]!==8)return null;
     height=bytes.readUInt16BE(offset+3);width=bytes.readUInt16BE(offset+5);components=bytes[offset+7];
     if(![1,3].includes(components)||len!==8+3*components||width<1||height<1||width>1920||height>1920||width*height>2073600)return null;
   }
   if(marker===218){
     if(!width||!height||!quant||!huffman||len!==6+2*components||bytes[offset+2]!==components||
        bytes[end-3]!==0||bytes[end-2]!==63||bytes[end-1]!==0||end>=bytes.length-2)return null;
     // Single entropy-coded scan. Only stuffed FF and restart markers are
     // allowed before the terminal EOI; no trailing payload or later metadata.
     for(let i=end;i<bytes.length-2;i++){
       if(bytes[i]!==255)continue;
       while(bytes[i+1]===255&&i+1<bytes.length-2)i++;
       const next=bytes[++i];
       if(i>=bytes.length-2||!(next===0||next>=208&&next<=215))return null;
     }
     return {mime:"image/jpeg",base64:value.base64,assetId:createHash("sha256").update(bytes).digest("hex"),byteLength:bytes.length,width,height};
   }
   offset=end;
 }
 return null;
}
// Only server-reencoded bytes can enter a reviewed publication lifecycle.
// Worker isolation bounds CPU time; strict preflight bounds input and pixels.
async function sanitizePoster(value){
 const source=posterImage(value);
 if(!source)return null;
 if(activeWorkers>=2)deny("resource-exhausted","Image processing is busy. Try again.");
 activeWorkers++;
 let worker,timer;
 try{
   worker=new Worker(join(__dirname,"school-display-media-worker.js"),{
     workerData:{base64:source.base64,width:source.width,height:source.height},
     resourceLimits:{maxOldGenerationSizeMb:48,maxYoungGenerationSizeMb:12,stackSizeMb:4}
   });
   const output=await new Promise((resolve,reject)=>{
     timer=setTimeout(()=>reject(new Error("Image processing timed out")),5000);
     worker.once("message",resolve);
     worker.once("error",reject);
     worker.once("exit",()=>reject(new Error("Image processing ended")));
   });
   const parsed=posterImage(output);
   return parsed&&parsed.width===source.width&&parsed.height===source.height?parsed:null;
 }catch{return null;}
 finally{clearTimeout(timer);try{if(worker)await worker.terminate();}finally{activeWorkers--;}}
}
function validAsset(row){
 return row&&typeof row.assetId==="string"&&DIGEST.test(row.assetId)&&typeof row.title==="string"&&row.title.length>0&&row.title.length<=100&&
  !/[\u0000-\u001f\u007f-\u009f]/.test(row.title)&&["draft","reviewed","retired"].includes(row.status)&&
  Number.isSafeInteger(row.byteLength)&&row.byteLength>0&&row.byteLength<=MAX_BYTES&&Number.isSafeInteger(row.width)&&row.width>0&&row.width<=1920&&
  Number.isSafeInteger(row.height)&&row.height>0&&row.height<=1920&&row.width*row.height<=2073600;
}
function registry(row,schoolId){
 if(!row)return {schoolId,revision:0,assets:[]};
 if(row.schoolId!==schoolId||!Number.isSafeInteger(row.revision)||row.revision<1||!Array.isArray(row.assets)||row.assets.length>MAX_ASSETS||
   !row.assets.every(validAsset)||new Set(row.assets.map(x=>x.assetId)).size!==row.assets.length)
   deny("failed-precondition","Display media registry requires review.");
 return row;
}
const summary=row=>({assetId:row.assetId,title:row.title,status:row.status,byteLength:row.byteLength,width:row.width,height:row.height});
async function manageSchoolDisplayMedia({db,tx,schoolId,uid,input,now}){
 if(!MEDIA_ACTIONS.has(input.action))deny("invalid-argument","Unknown display media action.");
 const root="schools/"+schoolId+"/",ref=db.doc(root+"configuration/display_media");
 const current=registry((await tx.get(ref)).data(),schoolId);
 const list=()=>({schoolId,revision:current.revision,assets:current.assets.map(summary),limit:MAX_ASSETS});
 if(input.action==="display_media_list")return list();
 const assetId=input.assetId;
 if(input.action==="display_media_get"){
   if(typeof assetId!=="string"||!DIGEST.test(assetId))deny("invalid-argument","Choose an exact media asset.");
   const asset=current.assets.find(x=>x.assetId===assetId);
   if(!asset)deny("not-found","Media asset not found.");
   const blob=(await tx.get(db.doc(root+"display_media_bytes/"+assetId))).data();
   const parsed=blob?.schoolId===schoolId&&blob.assetId===assetId?posterImage(blob.image):null;
   if(!parsed||parsed.assetId!==assetId||parsed.byteLength!==asset.byteLength||parsed.width!==asset.width||parsed.height!==asset.height)
     deny("failed-precondition","Media bytes require review.");
   return {schoolId,revision:current.revision,asset:summary(asset),image:{mime:parsed.mime,base64:parsed.base64}};
 }
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==current.revision||current.revision===Number.MAX_SAFE_INTEGER)
   deny("failed-precondition","Media registry changed. Refresh before saving.");
 let assets=current.assets.slice(),changed,action;
 if(input.action==="display_media_create"){
   const title=typeof input.title==="string"?input.title.trim():"";
   const parsed=await sanitizePoster(input.image);
   if(!title||title.length>100||/[\u0000-\u001f\u007f-\u009f]/.test(title)||!parsed)
     deny("invalid-argument","Choose a titled baseline JPEG within 128 KiB and 1920 × 1920 (maximum 2,073,600 pixels).");
   if(assets.some(x=>x.assetId===parsed.assetId))deny("already-exists","This exact image is already registered.");
   if(assets.length>=MAX_ASSETS)deny("resource-exhausted","Media registry capacity reached; contact support for a reviewed retention workflow.");
   const blobRef=db.doc(root+"display_media_bytes/"+parsed.assetId);
   if((await tx.get(blobRef)).data())deny("failed-precondition","Existing media bytes require review.");
   changed={assetId:parsed.assetId,title,status:"draft",byteLength:parsed.byteLength,width:parsed.width,height:parsed.height,createdAtMs:now,createdByUid:uid};
   assets.push(changed);action="display_media_created";
   tx.create(blobRef,{schoolId,assetId:parsed.assetId,image:{mime:parsed.mime,base64:parsed.base64},sanitizer:SANITIZER,createdAtMs:now});
 }else{
   if(typeof assetId!=="string"||!DIGEST.test(assetId))deny("invalid-argument","Choose an exact media asset.");
   const index=assets.findIndex(x=>x.assetId===assetId);
   if(index<0)deny("not-found","Media asset not found.");
   const asset=assets[index],review=input.action==="display_media_review";
   if(review?(asset.status!=="draft"||input.screenSafe!==true):asset.status==="retired")
     deny("failed-precondition","Review the exact draft or retire an existing media asset.");
   if(review){
     const blob=(await tx.get(db.doc(root+"display_media_bytes/"+assetId))).data();
     const parsed=blob?.schoolId===schoolId&&blob.assetId===assetId?posterImage(blob.image):null;
     if(blob?.sanitizer!==SANITIZER||!parsed||parsed.assetId!==assetId||parsed.byteLength!==asset.byteLength||parsed.width!==asset.width||parsed.height!==asset.height)
       deny("failed-precondition","Media bytes require trusted re-encoding before review.");
   }
   // Reviewed is not published. No TV feed or public asset route reads this registry.
   changed={...asset,status:review?"reviewed":"retired",updatedAtMs:now,updatedByUid:uid};
   assets[index]=changed;action=review?"display_media_reviewed":"display_media_retired";
 }
 const revision=current.revision+1;
 tx.set(ref,{schoolId,revision,assets});
 tx.create(db.collection(root+"directory_audit").doc(),{schoolId,actorUid:uid,action,assetId:changed.assetId,revision,createdAtMs:now});
 return {schoolId,revision,asset:summary(changed)};
}
// Publication is separately gated; this does not authorize device delivery.
function mediaPublicationEnabled(env=process.env){return env.ADMINERVA_TV_MEDIA_ENABLED==="true"&&env.ADMINERVA_TV_MEDIA_PUBLICATION_ENABLED==="true";}
async function reviewedMediaCatalog({db,tx,schoolId}){
 const current=registry((await tx.get(db.doc("schools/"+schoolId+"/configuration/display_media"))).data(),schoolId);
 return current.assets.filter(a=>a.status==="reviewed").map(summary);
}
async function reviewedMediaAsset({db,tx,schoolId,assetId}){
 if(typeof assetId!=="string"||!DIGEST.test(assetId))deny("invalid-argument","Choose an exact reviewed image.");
 const catalog=await reviewedMediaCatalog({db,tx,schoolId});
 const asset=catalog.find(a=>a.assetId===assetId);
 if(!asset)deny("failed-precondition","The selected image is no longer reviewed and available.");
 const blob=(await tx.get(db.doc("schools/"+schoolId+"/display_media_bytes/"+assetId))).data();
 const parsed=blob?.schoolId===schoolId&&blob.assetId===assetId&&blob.sanitizer===SANITIZER?posterImage(blob.image):null;
 if(!parsed||parsed.assetId!==assetId||parsed.byteLength!==asset.byteLength||parsed.width!==asset.width||parsed.height!==asset.height)
   deny("failed-precondition","The selected image requires review.");
 return {asset,image:{mime:parsed.mime,base64:parsed.base64}};
}
module.exports={MEDIA_ACTIONS,posterImage,sanitizePoster,manageSchoolDisplayMedia,MAX_BYTES,MAX_ASSETS,mediaPublicationEnabled,reviewedMediaCatalog,reviewedMediaAsset};
