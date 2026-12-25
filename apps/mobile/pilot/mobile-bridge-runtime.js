/* Native document-start script, bundled in native host; never loaded as a web module.
 * Config is supplied by the native owner from the verified redemption, not the URL.
 * This code is not an authorization boundary; native message gate + Firebase are.
 */
(function(config){
 "use strict";
 if(window.top!==window||!config||!["android","ios"].includes(config.kind)||
  !["restricted-pilot","release","engineering-test"].includes(config.channel)||
  typeof config.uid!=="string"||!config.uid||config.uid.length>128||
  location.origin!==config.origin||!location.pathname.startsWith(config.prefix)||
  Object.hasOwn(window,"adminervaClient"))return;
 const page=location.pathname.slice(config.prefix.length);
 if(!/^[A-Za-z0-9-]{1,100}[.]html$/.test(page))return;
 const atBootstrap=location.href===config.bootstrap;
 if(!atBootstrap&&["login.html","native-connect.html","desktop-session.html","mobile-session.html"].includes(page))return;
 let nextId=0,queue=Promise.resolve(),closed=false,consumed=false,confirmed=false,closePromise=null;
 const android=window.AdminervaGrantTransport,ios=window.webkit?.messageHandlers?.AdminervaGrantTransport;
 const transport=config.kind==="android"?android:ios;
 if(typeof transport?.postMessage!=="function")return;
 function send(action,uid,count){
  const id=String(++nextId);
  const request={action,uid:uid||"",id};
  if(action==="badge")request.count=count;
  const run=()=>new Promise((resolve,reject)=>{
   let done=false;
   const finish=(value,error)=>{
    if(done)return;
    done=true;clearTimeout(timer);
    if(config.kind==="android")android.onmessage=null;
    error?reject(Error("Native session transport unavailable")):resolve(value);
   };
   const timer=setTimeout(()=>finish(null,true),8000);
   try{
    if(config.kind==="android"){
     android.onmessage=event=>{
      try{const result=JSON.parse(event.data);if(result?.id===id)finish(result,false);}catch{}
     };
     android.postMessage(JSON.stringify(request));
    }else Promise.resolve(ios.postMessage(request)).then(value=>finish(value,false),()=>finish(null,true));
   }catch{finish(null,true);}
  });
  const pending=queue.then(run,run);
  queue=pending.catch(()=>{});
  return pending;
 }
 const api={kind:config.kind,channel:config.channel,protocol:1,shellVersion:config.version,
  accountUid:config.uid,capabilities:Object.freeze([]),
  reportSignedOut:()=>{
   if(closePromise)return closePromise;
   closed=true;
   closePromise=send("revoke").then(result=>{
    if(result?.accepted!==true)throw Error("Native session not closed");
    return true;
   }).catch(error=>{closePromise=null;throw error;});
   return closePromise;
  }};
 if(!atBootstrap&&config.kind==="android"&&config.channel==="restricted-pilot"&&
    typeof config.resumeCredential==="string"&&/^[A-Za-z0-9_-]{43}$/.test(config.resumeCredential)){
  // Public lookup reference only, not a signing key or a session token.
  api.resumeCredentialId=config.resumeCredential;
 }
 if(!atBootstrap&&config.kind==="android"&&config.channel==="restricted-pilot"&&config.nativePush==="true"){
  const push=window.AdminervaNativePushTransport;
  if(typeof push?.postMessage==="function"){
   let pushId=0,pushQueue=Promise.resolve();
   function exchangePush(action,uid,bearer=""){
    if(closed||uid!==config.uid||(action!=="status"&&(typeof bearer!=="string"||bearer.length<32||bearer.length>16384)))return Promise.resolve({state:"unavailable"});
    const id=String(++pushId);
    const run=()=>new Promise(resolve=>{
     let done=false;
     const finish=state=>{
      if(done)return;done=true;clearTimeout(timer);push.onmessage=null;
      resolve({state:closed?"unavailable":state});
     };
     const timer=setTimeout(()=>finish("cleanup-pending"),action==="status"?5000:action==="disable"?15000:160000);
     push.onmessage=event=>{
      try{
       const result=JSON.parse(event.data);
       if(result?.id===id)finish(["active","off","unavailable","cleanup-pending","permission-required","canceled","not-enabled","proof-timeout"].includes(result.state)?result.state:"unavailable");
      }catch{}
     };
     try{push.postMessage(JSON.stringify({action,uid,id,...(action==="status"?{}:{bearer})}));}
     catch{finish("unavailable");}
    });
    const task=pushQueue.then(run,run);pushQueue=task.catch(()=>{});return task;
   }
   if(["settings.html","student-settings.html","school-student-settings.html"].includes(page)){
    api.getNativePushStatus=uid=>exchangePush("status",uid);
    api.enableNativePush=(uid,bearer)=>exchangePush("enable",uid,bearer);
   }
   api.disableNativePush=(uid,bearer)=>exchangePush("disable",uid,bearer);
  }
 }
 // Narrow native picker, independent of credential/revocation message queue.
 // No filenames, paths or URI grants are returned to the renderer.
 const studioFiles=page==="student-playground.html"&&config.zipPicker==="true";
 const registrarDocuments=["school-student-records.html","school-enrollment.html"].includes(page);
 const schoolDocuments=(registrarDocuments||["teacher-advisory.html","class-record.html"].includes(page))&&config.documentSave==="true";
 const admissionPicker=page==="school-enrollment.html"&&config.admissionPicker==="true";
 const admissionCamera=admissionPicker&&config.admissionCamera==="true";
 if(!atBootstrap&&(studioFiles||schoolDocuments||admissionPicker)&&(config.kind==="android"||config.kind==="ios"&&config.iosFiles==="true")&&config.channel==="restricted-pilot"){
  const files=config.kind==="android"?window.AdminervaStudioFileTransport:window.webkit?.messageHandlers?.AdminervaStudioFileTransport;
  let fileSequence=0,picking=false;
  function validBase64(value){
   return typeof value==="string"&&value.length>0&&value.length<=4000000&&
     value.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(value);
  }
  function exchangeFile(raw,id,allowed,timeout=120000){
   return new Promise(resolve=>{
    let done=false;
    const finish=result=>{
     if(done)return;done=true;clearTimeout(timer);if(config.kind==="android")files.onmessage=null;
     resolve(closed?{state:"unavailable"}:result);
    };
    const timer=setTimeout(()=>finish({state:"unavailable"}),timeout);
    const accept=result=>{
     try{
      if(result?.id!==id)return;
      if(result.state==="selected"&&allowed.includes("selected")&&validBase64(result.base64))
       finish({state:"selected",base64:result.base64});
      else finish({state:allowed.includes(result.state)&&result.state!=="selected"?result.state:"invalid"});
     }catch{finish({state:"invalid"});}
    };
    try{
     if(config.kind==="android"){
      files.onmessage=event=>{try{accept(JSON.parse(event.data));}catch{finish({state:"invalid"});}};
      files.postMessage(raw);
     }else Promise.resolve(files.postMessage(raw)).then(accept,()=>finish({state:"unavailable"}));
    }catch{finish({state:"unavailable"});}
   });
  }
  if(typeof files?.postMessage==="function"){
   if(studioFiles)api.pickStudioZip=async()=>{
    if(closed||picking)return {state:"unavailable"};
    picking=true;
    const id=String(++fileSequence);
    try{return await exchangeFile("pick:"+id,id,["selected","canceled","invalid","unavailable"]);}
    finally{picking=false;}
   };
   if(admissionPicker)api.pickAdmissionDocument=async()=>{
    if(closed||picking)return {state:"unavailable"};
    picking=true;
    const id=String(++fileSequence);
    try{
     const result=await exchangeFile("pick-admission:"+id,id,["selected","canceled","invalid","unavailable"]);
     if(result.state==="selected"&&result.base64.length>2796204)return {state:"invalid"};
     return result;
    }finally{picking=false;}
   };
   if(admissionCamera)api.captureAdmissionPhoto=async()=>{
    if(closed||picking)return {state:"unavailable"};
    picking=true;const id=String(++fileSequence);
    try{
     const result=await exchangeFile("capture-admission:"+id,id,["selected","canceled","invalid","unavailable","denied"]);
     if(result.state==="selected"&&result.base64.length>2796204)return {state:"invalid"};
     return result;
    }finally{picking=false;}
   };
   async function saveDocument(name,base64,stillCurrent,pattern){
    if(closed||picking||typeof name!=="string"||!pattern.test(name)||
       !validBase64(base64)||typeof stillCurrent!=="function")return {state:"unavailable"};
    if(!stillCurrent())return {state:"canceled"};
    picking=true;
    const id=String(++fileSequence);
    let committing=false;
    try{
     const destination=await exchangeFile("save:"+id+":"+name,id,["ready","canceled","invalid","unavailable"]);
     if(destination.state!=="ready")return destination;
     if(closed||!stillCurrent())return {state:"canceled"};
     committing=true;
     return await exchangeFile("write:"+id+":"+base64,id,["saved","canceled","invalid","unavailable"],config.kind==="ios"?120000:30000);
    }finally{
     // Cancel only a not-yet-committed destination. A provider may already have
     // created an empty document; never retry a write whose outcome is unknown.
     if(!committing){try{const canceled=files.postMessage("cancel:"+id);if(config.kind==="ios")Promise.resolve(canceled).catch(()=>{});}catch{}}
     picking=false;
    }
   }
   if(studioFiles&&config.zipSave==="true")api.saveStudioZip=(name,base64,stillCurrent)=>
    saveDocument(name,base64,stillCurrent,/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}[.]zip$/);
   if(schoolDocuments)api.saveSchoolDocument=(name,base64,stillCurrent)=>
    saveDocument(name,base64,stillCurrent,registrarDocuments? /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}[.](csv|xlsx|pdf|jpg|png)$/: /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}[.](csv|xlsx)$/);
  }
 }
 // Integrated, status-only exam module. Never requests OS access or sends identifiers.
 if(!atBootstrap&&page==="student-playground.html"&&config.channel!=="engineering-test"){
  api.getCompanionStatus=async()=>{
   if(closed)return null;
   const result=await send("companion-status");
   if(closed||result?.protocol!==1||result.connection!=="unavailable"||
      result.reason!=="monitoring-not-released"||result.monitoringActive!==false||
      result.captureActive!==false||result.permissionsRequested!==false)return null;
   return {protocol:1,connection:"unavailable",reason:"monitoring-not-released",
    monitoringActive:false,captureActive:false,permissionsRequested:false};
  };
 }
 if(!atBootstrap&&config.badge==="true"&&config.channel!=="engineering-test"){
  api.setNotificationBadge=async(uid,count)=>{
   if(closed||uid!==config.uid||!Number.isSafeInteger(count)||count<0||count>99)return false;
   return (await send("badge",uid,count))?.accepted===true;
  };
 }
 if(atBootstrap){
  api.consumeSignInGrant=async()=>{
   if(closed||consumed)return null;
   consumed=true;
   const result=await send("consume");
   if(closed||result?.uid!==config.uid||typeof result.customToken!=="string"||result.customToken.length<32)return null;
   return {uid:result.uid,customToken:result.customToken};
  };
  api.confirmSignIn=async uid=>{
   if(closed||!consumed||confirmed||uid!==config.uid)return false;
   const result=await send("confirm",uid);
   confirmed=!closed&&result?.accepted===true;
   return confirmed;
  };
 }
 Object.defineProperty(window,"adminervaClient",{value:Object.freeze(api),writable:false,configurable:false});
})(/*__NATIVE_CONFIG__*/);
