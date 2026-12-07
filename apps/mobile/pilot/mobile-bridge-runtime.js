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
 // Narrow Android picker, independent of credential/revocation message queue.
 // No filenames, paths or URI grants are returned to the renderer.
 if(!atBootstrap&&page==="student-playground.html"&&config.kind==="android"&&
    config.channel==="restricted-pilot"&&config.zipPicker==="true"){
  const files=window.AdminervaStudioFileTransport;
  let fileSequence=0,picking=false;
  if(typeof files?.postMessage==="function")api.pickStudioZip=async()=>{
   if(closed||picking)return {state:"unavailable"};
   picking=true;
   const id=String(++fileSequence);
   return new Promise(resolve=>{
    let done=false;
    const finish=result=>{
     if(done)return;done=true;clearTimeout(timer);files.onmessage=null;picking=false;
     resolve(closed?{state:"unavailable"}:result);
    };
    const timer=setTimeout(()=>finish({state:"unavailable"}),120000);
    files.onmessage=event=>{
     try{
      const result=JSON.parse(event.data);
      if(result?.id!==id)return;
      if(result.state==="selected"&&typeof result.base64==="string"&&result.base64.length<=4000000&&
         /^[A-Za-z0-9+/]+={0,2}$/.test(result.base64)&&result.base64.length%4===0){
       finish({state:"selected",base64:result.base64});
      }else finish({state:["canceled","invalid","unavailable"].includes(result.state)?result.state:"invalid"});
     }catch{finish({state:"invalid"});}
    };
    try{files.postMessage("pick:"+id);}catch{finish({state:"unavailable"});}
   });
  };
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
