// Local document saving only. No server requests, persistent storage or generic filesystem API.
const formats=Object.freeze({csv:"text/csv",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",pdf:"application/pdf",jpg:"image/jpeg",png:"image/png"});
const maxNativeBytes=3000000;
let pageEpoch=0,exportBusy=false;
if(typeof window!=="undefined")window.addEventListener("pagehide",()=>{++pageEpoch;});

export function captureSchoolDocumentExport(scope,getUid,getContext){
 if(!scope?.current||typeof getUid!=="function"||typeof getContext!=="function")throw Error("Choose your verified school first.");
 const uid=getUid(),schoolId=scope.current.schoolId,lease=scope.lease(),context=getContext(),epoch=pageEpoch;
 if(!uid||typeof schoolId!=="string"||!schoolId||scope.current.uid!==uid||scope.current.schoolId!==schoolId||!Array.isArray(context))throw Error("Verified export context is unavailable.");
 const snapshot=[...context];
 const stillCurrent=()=>{
  try{
   scope.assertLease(lease);
   const now=getContext();
   return epoch===pageEpoch&&getUid()===uid&&scope.current?.uid===uid&&scope.current.schoolId===schoolId&&Array.isArray(now)&&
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
 if(["android","ios"].includes(client?.kind)){
  if(client.protocol!==1||client.accountUid!==receipt.uid||typeof client.saveSchoolDocument!=="function")
   throw Error("Native document export is unavailable in this app build. Use Adminerva in your browser.");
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

/** Server custody retrieval is already authorized and audited. Bind bytes to
 * the listed document rather than trusting an arbitrary filename or URL. */
export function admissionDocumentBlob(result,row){
 const allowed={"application/pdf":"pdf","image/jpeg":"jpg","image/png":"png"};
 const format=allowed[result?.contentType],raw=result?.base64,max=2*1024*1024;
 if(!Object.hasOwn(allowed,result?.contentType)||!row||result.documentId!==row.documentId||result.contentType!==row.contentType||
    !Number.isSafeInteger(row.size)||row.size<=0||row.size>max||
    typeof raw!=="string"||!raw.length||raw.length>Math.ceil(max/3)*4||
    raw.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw Error("The retrieved document does not match its listed record.");
 const decoded=atob(raw);
 if(decoded.length!==row.size||btoa(decoded)!==raw)throw Error("The retrieved document size or encoding could not be verified.");
 const bytes=Uint8Array.from(decoded,c=>c.charCodeAt(0));
 const signatures={pdf:[37,80,68,70,45],jpg:[255,216,255],png:[137,80,78,71,13,10,26,10]};
 if(!signatures[format].every((value,index)=>bytes[index]===value))throw Error("The retrieved document format could not be verified.");
 return {blob:new Blob([bytes],{type:result.contentType}),format};
}

/** Admission selection is local only. The caller still invokes the existing
 * authorized custody mutation with the captured application revision. */
export function admissionUploadPayload(raw,declaredType=""){
 const max=2*1024*1024;
 if(typeof raw!=="string"||!raw.length||raw.length>Math.ceil(max/3)*4||
    raw.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw Error("Choose a PDF, JPEG or PNG up to 2 MB.");
 const decoded=atob(raw);
 if(!decoded.length||decoded.length>max||btoa(decoded)!==raw)throw Error("Invalid file encoding or size.");
 const signatures=[["application/pdf",[37,80,68,70,45]],["image/jpeg",[255,216,255]],["image/png",[137,80,78,71,13,10,26,10]]];
 const match=signatures.find(([,signature])=>signature.every((value,index)=>decoded.charCodeAt(index)===value));
 if(!match||(declaredType&&declaredType!==match[0]))throw Error("Choose a valid PDF, JPEG or PNG.");
 return Object.freeze({base64:raw,contentType:match[0],size:decoded.length});
}
export async function readAdmissionUpload(file,receipt){
 if(!receipt?.stillCurrent?.())return null;
 if(!(file instanceof Blob)||!file.size||file.size>2*1024*1024)throw Error("Choose a PDF, JPEG or PNG up to 2 MB.");
 let bytes;
 try{bytes=new Uint8Array(await file.arrayBuffer());}
 catch(error){if(!receipt.stillCurrent())return null;throw error;}
 if(!receipt.stillCurrent())return null;
 return admissionUploadPayload(base64(bytes),file.type);
}
/** Display-only readiness; the native owner and server remain authoritative. */
export function admissionPickerAvailable(uid,client=globalThis.window?.adminervaClient){
 return Boolean(typeof uid==="string"&&uid&&["android","ios"].includes(client?.kind)&&
   client.protocol===1&&client.accountUid===uid&&typeof client.pickAdmissionDocument==="function");
}
/** Camera availability is a UI hint, not a permission or school grant. */
export function admissionCameraAvailable(uid,client=globalThis.window?.adminervaClient){
 return admissionPickerAvailable(uid,client)&&client.kind==="ios"&&client.channel==="restricted-pilot"&&typeof client.captureAdmissionPhoto==="function";
}
/** Local image review only; never render PDFs, HTML or unvalidated bytes. */
export function admissionImagePreview(payload){
 if(!["image/jpeg","image/png"].includes(payload?.contentType))return null;
 const checked=admissionUploadPayload(payload.base64,payload.contentType);
 if(checked.size!==payload.size)throw Error("Selected image size changed.");
 return new Blob([Uint8Array.from(atob(checked.base64),c=>c.charCodeAt(0))],{type:checked.contentType});
}
export async function chooseAdmissionUpload(receipt,{client=globalThis.window?.adminervaClient,camera=false}={}){
 if(!receipt?.stillCurrent?.())return null;
 if(!admissionPickerAvailable(receipt.uid,client))throw Error("Native admission file selection is unavailable in this app build. Use Adminerva in your browser.");
 if(camera&&!admissionCameraAvailable(receipt.uid,client))throw Error("Direct document capture is unavailable in this app build.");
 let result;
 try{result=camera?await client.captureAdmissionPhoto():await client.pickAdmissionDocument();}
 catch(error){if(!receipt.stillCurrent())return null;throw error;}
 if(!receipt.stillCurrent()||result?.state==="canceled")return null;
 if(result?.state==="denied")throw Error("Camera access is not allowed. Use your device settings or choose an existing file.");
 if(result?.state!=="selected")throw Error(result?.state==="invalid"?"Choose a PDF, JPEG or PNG up to 2 MB.":"File selection was not completed. Try again.");
 return admissionUploadPayload(result.base64,camera?"image/jpeg":"");
}
