"use strict";
// Existing browser records predate a transport discriminator. A future
// server-owned native registration must never enter the legacy browser sender.
function browserPushEligible(data,uid){
 return Boolean(typeof uid==="string"&&uid&&data?.ownerUid===uid&&
  data.enabled===true&&typeof data.token==="string"&&data.token.length>20&&
  data.token.length<=4096&&!Object.hasOwn(data,"transport"));
}
// Future native delivery is an inbox-change hint, never a school record,
// user identity, arbitrary URL or private lock-screen message. No token
// acquisition, registration or transmission is authorized by this helper.
function nativeInboxSignal(platform){
 if(!["android","ios"].includes(platform))return null;
 const data={adminervaKind:"inbox_refresh",protocol:"1"};
 if(platform==="android")return {data,android:{ttl:60000,priority:"normal"}};
 return {data,apns:{headers:{"apns-push-type":"background","apns-priority":"5","apns-expiration":"0"},payload:{aps:{contentAvailable:true}}}};
}
// A proof message is not an alert and carries no account or school context.
function nativePushProofMessage(platform,nonce){
 if(typeof nonce!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(nonce))return null;
 const envelope=nativeInboxSignal(platform);
 if(!envelope)return null;
 return {...envelope,data:{adminervaKind:"device_proof",protocol:"1",nonce}};
}
module.exports={browserPushEligible,nativeInboxSignal,nativePushProofMessage};
