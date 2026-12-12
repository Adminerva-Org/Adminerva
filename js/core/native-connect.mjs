/** System-browser approval uses a separate in-memory Firebase Auth instance.
 * The ordinary Adminerva browser session is never signed out or replaced.
 * A fresh OAuth popup and exact displayed UID are required for approval.
 */
import {initializeApp} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,onAuthStateChanged,GoogleAuthProvider,GithubAuthProvider,signInWithPopup,signOut} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {firebaseConfig} from "./firebase-config.mjs";
import {validFlowId,recentProviderAuth,currentApprovalProof} from "./native-connect-model.mjs?v=20261212-isolated-approval1";
const app=initializeApp(firebaseConfig,"adminerva-device-approval");
const approvalAuth=initializeAuth(app,{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
const flowId=new URLSearchParams(location.search).get("flow");
const status=document.getElementById("native-connect-status");
const identity=document.getElementById("native-identity");
const providerSelection=document.getElementById("native-provider-selection");
const accountLabel=document.getElementById("native-account");
const approveButton=document.getElementById("native-approve");
const codeInput=document.getElementById("native-pair-code");
const googleButton=document.getElementById("native-google"),githubButton=document.getElementById("native-github");
const switchButton=document.getElementById("native-use-another");
let busy=false,approved=false,proof=null,expiryTimer=null;
function showStatus(message){status.textContent=message;}
function freshProof(user){return currentApprovalProof({user,currentUser:approvalAuth.currentUser,proof});}
function clearProof(){proof=null;codeInput.value="";clearTimeout(expiryTimer);expiryTimer=null;}
function render(message){
 const user=approvalAuth.currentUser,valid=validFlowId(flowId);
 if(!valid){
  identity.hidden=true;providerSelection.hidden=true;
  showStatus("This pairing link is invalid. Begin again inside your Adminerva application.");
  return;
 }
 if(proof&&!freshProof(user))clearProof();
 const verified=freshProof(user);
 identity.hidden=!verified||approved;
 providerSelection.hidden=verified||approved;
 accountLabel.textContent=verified?"Verified account: "+user.email:"";
 approveButton.disabled=busy||!verified||approved;
 codeInput.disabled=busy||!verified||approved;
 switchButton.disabled=busy||approved;
 googleButton.disabled=busy||approved;githubButton.disabled=busy||approved;
 if(approved){showStatus("Device approved. Return to the application to finish signing in.");return;}
 showStatus(message||(verified?"Confirm the account above and enter the code displayed by your own Adminerva application.":"Choose the account you want to connect to this application. Your website session stays signed in."));
}
onAuthStateChanged(approvalAuth,()=>render());
async function authenticate(provider){
 if(busy||approved||!validFlowId(flowId)||freshProof(approvalAuth.currentUser))return;
 busy=true;clearProof();render("Opening account verification…");
 let message;
 try{
  // Only this named, in-memory auth session is cleared. Never mutate default Auth.
  if(approvalAuth.currentUser)await signOut(approvalAuth);
  const result=await signInWithPopup(approvalAuth,provider);
  const user=result.user;
  if(!user?.emailVerified||!user.email)throw Error("verified-email-required");
  const token=await user.getIdTokenResult(true);
  if(!recentProviderAuth(token.authTime))throw Error("recent-signin-required");
  if(approvalAuth.currentUser?.uid!==user.uid||approvalAuth.currentUser.email!==user.email)throw Error("account-changed");
  proof=Object.freeze({uid:user.uid,email:user.email,verifiedAt:Date.now()});
  expiryTimer=setTimeout(()=>render(),4*60*1000);
 }catch(error){
  clearProof();
  try{await signOut(approvalAuth);}catch{}
  message=error?.code==="auth/popup-closed-by-user"?"The verification window was closed. Retry when ready.":
   error?.message==="verified-email-required"?"Use an account with a verified email address.":
   "Verification failed. Use the provider linked to your Adminerva account and try again.";
 }finally{busy=false;render(message);}
}
googleButton.addEventListener("click",()=>{
 const provider=new GoogleAuthProvider();
 provider.setCustomParameters({prompt:"select_account"});
 void authenticate(provider);
});
githubButton.addEventListener("click",()=>{
 const provider=new GithubAuthProvider();
 provider.addScope("read:user");provider.addScope("user:email");
 void authenticate(provider);
});
switchButton.addEventListener("click",async()=>{
 if(busy||approved)return;
 busy=true;clearProof();render("Choose another account…");
 let message;
 try{await signOut(approvalAuth);}catch{message="Could not clear the device verification session. Reopen the pairing link before continuing.";}
 finally{busy=false;render(message);}
});
approveButton.addEventListener("click",async()=>{
 const user=approvalAuth.currentUser;
 if(busy||approved||!freshProof(user)||!validFlowId(flowId))return;
 const confirmationCode=codeInput.value.trim();
 if(!/^\d{8}$/.test(confirmationCode)){showStatus("Enter the eight-digit code shown by your own Adminerva application.");return;}
 const expectedUid=user.uid;
 busy=true;render("Authorizing this device…");
 let message;
 try{
  const current=await user.getIdTokenResult(true);
  if(!freshProof(user)||!recentProviderAuth(current.authTime))throw Error("recent-signin-required");
  const action=httpsCallable(getFunctions(app,"asia-southeast1"),"nativeClientHandoff");
  const result=await action({action:"authorize",flowId,confirmationCode,expectedUid});
  if(result.data?.state!=="approved")throw Error("Unexpected pairing state.");
  approved=true;clearProof();
  // Local approval credentials are no longer needed after the server commits.
  try{await signOut(approvalAuth);}catch{}
 }catch(error){
  const code=String(error?.code||"");
  if(code.includes("unauthenticated")||error.message==="recent-signin-required"){
   clearProof();try{await signOut(approvalAuth);}catch{}
  }
  message=code.includes("resource-exhausted")?"Too many attempts. Start a fresh sign-in later or contact your administrator.":
   code.includes("failed-precondition")?"Device pairing expired or native sign-in is not enabled. Start again in the application.":
   code.includes("unauthenticated")||error.message==="recent-signin-required"?"Verify your account again before authorizing the device.":
   code.includes("permission-denied")?"The code or account was not accepted. Check the device code and your account.":
   "Device approval could not finish. Check the code and try again.";
 }finally{busy=false;render(message);}
});
window.addEventListener("pageshow",()=>render());
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")render();});
render();
