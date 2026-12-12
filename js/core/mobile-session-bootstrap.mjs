import {mobilePrivateBridge,admitMobileWorkspace} from "./mobile-session-admission.mjs";
const status=document.getElementById("mobile-session-status");
async function bootstrap(){
 const native=mobilePrivateBridge(window.adminervaClient);
 if(!native||typeof native.consumeSignInGrant!=="function"||typeof native.confirmSignIn!=="function"){
  status.textContent="This page requires an authorized Adminerva mobile application.";
  return;
 }
 try{
  const [{auth,nativeSessionValidator},{signInWithCustomToken,signOut},{resolveAccountAccess},{sessionDestination}]=await Promise.all([
   import("./firebase-core.js"),
   import("https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js"),
   import("./staff-session-v4-pilot.mjs"),
   import("./session-destination-v4-pilot.mjs")
  ]);
  const result=await admitMobileWorkspace({native,auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination,validateSession:nativeSessionValidator});
  status.textContent="Opening your Adminerva workspace…";
  location.replace(result.destination);
 }catch{
  status.textContent="School sign-in could not finish. Return to the application and try again.";
  try{await native.reportSignedOut();}catch{}
 }
}
void bootstrap();
