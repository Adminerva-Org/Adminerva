// Local document saving only. No server requests, persistent storage or generic filesystem API.
const formats=Object.freeze({csv:"text/csv",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",pdf:"application/pdf"});
const maxNativeBytes=3000000;
let pageEpoch=0,exportBusy=false;
if(typeof window!=="undefined")window.addEventListener("pagehide",()=>{++pageEpoch;});

export function captureSchoolDocumentExport(scope,getUid,getContext){
 if(!scope?.current||typeof getUid!=="function"||typeof getContext!=="function")throw Error("Choose your verified school first.");
 const uid=getUid(),lease=scope.lease(),context=getContext(),epoch=pageEpoch;
 if(!uid||scope.current.uid!==uid||!Array.isArray(context))throw Error("Verified export context is unavailable.");
 const snapshot=[...context];
 const stillCurrent=()=>{
  try{
   scope.assertLease(lease);
   const now=getContext();
   return epoch===pageEpoch&&getUid()===uid&&scope.current?.uid===uid&&Array.isArray(now)&&
    now.length===snapshot.length&&snapshot.every((value,index)=>value===now[index]);
  }catch{return false;}
 };
 return Object.freeze({uid,stillCurrent});
}
export function documentFilename(filename,format){
 if(!Object.hasOwn(formats,format))throw Error("Unsupported document format.");
 const suffix="."+format;
 const stem=String(filename||"document").replace(new RegExp("[.]"+format+"$","i"),"")
  .replace(/[^A-Za-z0-9_.-]+/g,"_").replace(/^[._]+|[._]+$/g,"").slice(0,120)||"document";
 return stem+suffix;
}
function base64(bytes){
 let text="";
 for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(text);
}
export async function saveSchoolDocument(blob,filename,format,receipt,{client=globalThis.window?.adminervaClient}={}){
 if(!receipt?.stillCurrent?.())return "canceled";
 if(!(blob instanceof Blob)||!blob.size||!Object.hasOwn(formats,format)||blob.type.split(";")[0]!==formats[format])
  throw Error("Invalid document format.");
 const name=documentFilename(filename,format);
 if(client?.kind==="android"){
  if(client.protocol!==1||client.accountUid!==receipt.uid||typeof client.saveSchoolDocument!=="function")
   throw Error("Native document export is unavailable in this Android build. Use Adminerva in your browser.");
  if(exportBusy)throw Error("Finish the current document export first.");
  if(blob.size>maxNativeBytes)throw Error("This document exceeds the 3 MB native export limit. Use Adminerva in your browser.");
  exportBusy=true;
  try{
   const data=base64(new Uint8Array(await blob.arrayBuffer()));
   if(!receipt.stillCurrent())return "canceled";
   const result=await client.saveSchoolDocument(name,data,receipt.stillCurrent);
   if(!receipt.stillCurrent()||result?.state==="canceled")return "canceled";
   if(result?.state!=="saved")throw Error("Document save was not confirmed. Check the selected location for an incomplete file before retrying.");
   return "saved";
  }finally{exportBusy=false;}
 }
 if(!receipt.stillCurrent())return "canceled";
 const url=URL.createObjectURL(blob),link=document.createElement("a");
 try{link.href=url;link.download=name;link.hidden=true;document.body.append(link);link.click();}
 finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return "download-started";
}
export function schoolDocumentStatus(result){
 return result==="saved"?"Document saved to the selected location.":result==="download-started"?"Document download started.":"Export canceled; no document write was confirmed.";
}
