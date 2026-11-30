/** Shared school admission, but an exact native UID is mandatory on mobile.
 * Host-provided grant is transient, never stored in a URL or web storage.
 * Native host must retain the view hidden until confirmation and destroy it
 * on any failed or canceled admission without deleting recovery data.
 */
import {eligibleNativeWorkspace} from "./native-session-admission.mjs";
export function mobilePrivateBridge(value){
 return value&&["android","ios"].includes(value.kind)&&value.protocol===1&&
  ["restricted-pilot","release"].includes(value.channel)&&
  typeof value.accountUid==="string"&&value.accountUid.length>0&&value.accountUid.length<=128&&
  typeof value.reportSignedOut==="function"?value:null;
}
export async function admitMobileWorkspace({native,auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination}){
 if(!mobilePrivateBridge(native)||typeof native.consumeSignInGrant!=="function"||
    typeof native.confirmSignIn!=="function")throw Error("Native session bridge unavailable");
 const expectedUid=native.accountUid;
 try{
  // Wait for Firebase persistence initialization and clear any unexpected
  // session before the one-use token is requested. Never adopt stale auth.
  await auth.authStateReady();
  if(auth.currentUser)await signOut(auth);
  if(auth.currentUser)throw Error("Previous session not cleared");
  const grant=await native.consumeSignInGrant();
  if(!grant||grant.uid!==expectedUid||typeof grant.customToken!=="string"||grant.customToken.length<32)
   throw Error("Invalid account-bound grant");
  const credential=await signInWithCustomToken(auth,grant.customToken);
  if(credential.user?.uid!==expectedUid||auth.currentUser?.uid!==expectedUid)
   throw Error("Account identity mismatch");
  const access=await resolveAccountAccess(credential.user);
  if(!eligibleNativeWorkspace(credential.user,access)||auth.currentUser?.uid!==expectedUid)
   throw Error("Verified school membership required");
  const destination=sessionDestination("",access);
  if(!["student-home.html","teacher-home.html","school-admin.html","school-enrollment.html","owner-schools.html"].includes(destination))
   throw Error("No eligible school workspace");
  if(await native.confirmSignIn(expectedUid)!==true||auth.currentUser?.uid!==expectedUid)
   throw Error("Native session not confirmed");
  return {uid:expectedUid,destination};
 }catch{
  // Cleanup is unconditional: even a mismatched Firebase result or partially
  // initialized prior session must not survive a failed attempt.
  try{await signOut(auth);}catch{}
  try{await native.reportSignedOut();}catch{}
  throw Error("School sign-in could not finish");
 }
}
