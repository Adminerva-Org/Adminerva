/** Shared school admission, but an exact native UID is mandatory on mobile.
 * Host-provided grant is transient, never stored in a URL or web storage.
 * Native host must retain the view hidden until confirmation and destroy it
 * on any failed or canceled admission without deleting recovery data.
 */
import {admitAccountBoundWorkspace} from "./native-session-admission.mjs";
export function mobilePrivateBridge(value){
 return value&&["android","ios"].includes(value.kind)&&value.protocol===1&&
  ["restricted-pilot","release"].includes(value.channel)&&
  typeof value.accountUid==="string"&&value.accountUid.length>0&&value.accountUid.length<=128&&
  typeof value.reportSignedOut==="function"?value:null;
}
export async function admitMobileWorkspace({native,auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination,validateSession}){
 if(!mobilePrivateBridge(native)||typeof native.consumeSignInGrant!=="function"||
    typeof native.confirmSignIn!=="function")throw Error("Native session bridge unavailable");
 return admitAccountBoundWorkspace({expectedUid:native.accountUid,consumeGrant:()=>native.consumeSignInGrant(),
  confirm:uid=>native.confirmSignIn(uid),close:()=>native.reportSignedOut(),auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination,validateSession});
}
