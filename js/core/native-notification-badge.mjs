/** Non-authoritative projection of the existing visible unread count. */
export function publishNativeUnreadBadge({native,uid,currentUid,count}={}){
 if(!native||native.protocol!==1||!["restricted-pilot","release"].includes(native.channel)||
    typeof native.setNotificationBadge!=="function"||typeof uid!=="string"||!uid||uid!==currentUid||
    !Number.isSafeInteger(count)||count<0)return false;
 if(native.accountUid&&native.accountUid!==uid)return false;
 try{Promise.resolve(native.setNotificationBadge(uid,Math.min(99,count))).catch(()=>{});return true;}catch{return false;}
}
