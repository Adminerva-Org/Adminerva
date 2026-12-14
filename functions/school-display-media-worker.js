"use strict";
const {parentPort,workerData}=require("node:worker_threads");
const jpeg=require("jpeg-js");
try{
 const {base64,width,height}=workerData;
 const decoded=jpeg.decode(Buffer.from(base64,"base64"),{useTArray:true,formatAsRGBA:true,tolerantDecoding:false,maxResolutionInMP:2.1,maxMemoryUsageInMB:48});
 if(decoded.width!==width||decoded.height!==height||decoded.data.length!==width*height*4)throw Error("Unexpected dimensions");
 let image=null;
 for(const quality of [85,70,55,40,25]){
   const encoded=jpeg.encode({width,height,data:decoded.data},quality).data;
   if(encoded.length<=128*1024){image={mime:"image/jpeg",base64:Buffer.from(encoded).toString("base64")};break;}
 }
 parentPort.postMessage(image);
}catch{parentPort.postMessage(null);}
