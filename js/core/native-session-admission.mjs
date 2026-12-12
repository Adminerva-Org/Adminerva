/** Client-side route hint only; the canonical backend still enforces tenancy. */
export function eligibleNativeWorkspace(user,access){
 if(!user?.uid||user.emailVerified!==true||
    typeof user.email!=="string"||!user.email.trim()||
    !access||typeof access!=="object")return false;
 return Boolean(access.platformAdmin===true||access.schoolAdmin===true||
  access.schoolRegistrar===true||access.schoolTeacher===true||
  access.schoolStudent===true||["admin","teacher"].includes(access.role)||
  ["admin","teacher"].includes(access.legacyRole)||
  (Array.isArray(access.students)&&access.students.length>0));
}

/** A native owner provides an exact UID and one-use grant. Both clients use the same admission and rollback. */
export async function admitAccountBoundWorkspace({expectedUid,consumeGrant,confirm,close,auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination}){
 try{
  if(typeof expectedUid!=="string"||!expectedUid||expectedUid.length>128)throw Error("Missing native account identity");
  await auth.authStateReady();
  if(auth.currentUser)await signOut(auth);
  if(auth.currentUser)throw Error("Previous session not cleared");
  const grant=await consumeGrant();
  if(!grant||grant.uid!==expectedUid||typeof grant.customToken!=="string"||grant.customToken.length<32)throw Error("Invalid account-bound grant");
  const credential=await signInWithCustomToken(auth,grant.customToken);
  if(credential.user?.uid!==expectedUid||auth.currentUser?.uid!==expectedUid)throw Error("Account identity mismatch");
  const access=await resolveAccountAccess(credential.user);
  if(!eligibleNativeWorkspace(credential.user,access)||auth.currentUser?.uid!==expectedUid)throw Error("Verified school membership required");
  const destination=sessionDestination("",access);
  if(!["student-home.html","teacher-home.html","school-admin.html","school-enrollment.html","owner-schools.html"].includes(destination))throw Error("No eligible school workspace");
  if(await confirm(expectedUid)!==true||auth.currentUser?.uid!==expectedUid)throw Error("Native session not confirmed");
  return {uid:expectedUid,destination};
 }catch{
  try{await signOut(auth);}catch{}
  try{await close();}catch{}
  throw Error("School sign-in could not finish");
 }
}

/** A switch is explicit, page-local and bound to the existing Firebase Auth object. */
const desktopSwitchers=new WeakMap();
export async function switchDesktopAccount(auth,signOut){
 const run=desktopSwitchers.get(auth);
 if(!run)throw Error("Native account switch unavailable");
 return run(signOut);
}

/** Install before other desktop page consumers can observe Firebase Auth. The native owner remains authoritative. */
export async function installDesktopAccountGuard({auth,bridge,beforeAuthStateChanged,onAuthStateChanged,signOut,bootstrap=false}){
 let expectedUid=null,revoked=false,switchRequested=false,closePromise=null;
 try{const uid=await bridge.getSessionAccount();if(typeof uid==="string"&&uid&&uid.length<=128)expectedUid=uid;}catch{}
 const revoke=intent=>{
  if(revoked)return closePromise;
  revoked=true;
  try{closePromise=Promise.resolve(bridge.reportSignedOut(intent)).catch(()=>false);}
  catch{closePromise=Promise.resolve(false);}
  return closePromise;
 };
 const matches=user=>Boolean(expectedUid&&user?.uid===expectedUid);
 beforeAuthStateChanged(auth,user=>{
  if(user&&(revoked||!matches(user))){revoke();throw Error("Native account identity changed");}
 });
 await auth.authStateReady();
 // Firebase initial persistence hydration need not pass through the blocking callback.
 // Never allow a stale account to be observed by later importing page modules.
 if(auth.currentUser&&!matches(auth.currentUser)){
  revoke();try{await signOut(auth);}catch{throw Error("Native account cleanup failed");}
 }
 if(expectedUid&&!bootstrap&&!auth.currentUser)revoke();
 onAuthStateChanged(auth,user=>{
  if(user&&!matches(user)){revoke();void signOut(auth).catch(()=>{});}
  else if(!user&&expectedUid&&!bootstrap)revoke(switchRequested?"switch-account":undefined);
 });
 if(expectedUid&&!bootstrap)desktopSwitchers.set(auth,async finishSignOut=>{
  if(revoked||switchRequested||!matches(auth.currentUser)||typeof finishSignOut!=="function")
   throw Error("Native account switch unavailable");
  switchRequested=true;
  try{
   await finishSignOut(auth);
   if(auth.currentUser)throw Error("Previous session not cleared");
   // The auth observer may already have closed the window. Reuse its single
   // close result; never issue a second switch from a retired renderer.
   if(await revoke("switch-account")!==true)throw Error("Native session not closed");
  }finally{switchRequested=false;}
 });
 return expectedUid;
}
