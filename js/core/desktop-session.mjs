/** Trusted desktop bootstrap; same account-bound admission as mobile. */
import {auth,nativeSessionValidator} from "./firebase-core.js";
import {signInWithCustomToken,signOut} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {admitAccountBoundWorkspace} from "./native-session-admission.mjs";
import {resolveAccountAccess} from "./staff-session-v4-pilot.mjs";
import {sessionDestination} from "./session-destination-v4-pilot.mjs";
const status=document.getElementById("desktop-session-status");
async function bootstrap(){
 const native=window.adminervaClient;
 if(!native||native.kind!=="desktop"||native.protocol!==1||typeof native.consumeSignInToken!=="function"||
    typeof native.confirmSignIn!=="function"||typeof native.reportSignedOut!=="function"){
  status.textContent="This page is only available inside the authorized Adminerva Desktop application.";return;
 }
 try{
  const expectedUid=await native.getSessionAccount();
  const result=await admitAccountBoundWorkspace({expectedUid,auth,signInWithCustomToken,signOut,resolveAccountAccess,sessionDestination,validateSession:nativeSessionValidator,
   consumeGrant:async()=>({uid:expectedUid,customToken:await native.consumeSignInToken()}),
   confirm:uid=>native.confirmSignIn(uid),close:()=>native.reportSignedOut()});
  status.textContent="Opening your Adminerva workspace…";
  location.replace(result.destination);
 }catch{
  status.textContent="Desktop sign-in could not finish. No school record was changed. Start a new device sign-in from the app.";
  try{await native.reportSignedOut();}catch{}
 }
}
void bootstrap();
