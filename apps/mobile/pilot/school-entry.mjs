import {Capacitor,registerPlugin} from "./capacitor-core.js";
import {mountMobileSignIn} from "./mobile-signin-view.mjs";
import {exchangeMobilePairing} from "./mobile-pairing.mjs";
const root=document.querySelector("#school-signin"),notice=document.querySelector("#notice");
// A device connectivity hint is not proof of backend availability. Do not
// auto-retry authentication, reload the shell or change admission decisions.
const connectivity=document.querySelector("#mobile-connectivity");
function refreshConnectivity(){
 const offline=navigator.onLine===false;
 if(!connectivity)return;
 connectivity.textContent=offline?"Device reports offline. Reconnect to sign in or check updates.": "";
 connectivity.hidden=!offline;
}
window.addEventListener("online",refreshConnectivity);
window.addEventListener("offline",refreshConnectivity);
refreshConnectivity();
async function main(){
 const kind=Capacitor.getPlatform();
 if(!Capacitor.isNativePlatform()||!["android","ios"].includes(kind)||!Capacitor.isPluginAvailable("AdminervaPilotHost"))throw Error("Native host unavailable");
 const host=registerPlugin("AdminervaPilotHost"),app=registerPlugin("App");
 const info=await host.capabilities();
 if(info?.platform!==kind||info.protocol!==1||info.privateSessionReady!==true)throw Error("Unsupported device");
 let passwordBusy=false, updateBusy=false, biometricBusy=false, updateBlocked=kind==="android"&&info.pilotUpdateEnabled===true;
 const protectOption=document.querySelector("#pilot-resume-lock-option"),protectControl=document.querySelector("#pilot-resume-lock");
 const resumeSupported=info.biometricResumeSupported===true;
 protectOption.hidden=!resumeSupported;
 const protectSession=()=>resumeSupported&&protectControl.checked;
 const syncShell=()=>{root.inert=passwordBusy||updateBusy||biometricBusy||updateBlocked;protectControl.disabled=root.inert;};
 syncShell();
 const mounted=await mountMobileSignIn(root,{
  kind,app,isOnline:()=>navigator.onLine!==false,
  exchange:(action,pairing,options)=>{
   if(action==="redeem")throw Error("Native owner required");
   return exchangeMobilePairing(action,pairing,options);
  },
  openBrowser:async url=>{
   if((await host.openAuthorization({url}))?.completed!==true)throw Error("Browser unavailable");
  },
  redeemInHost:async(pairing,{signal})=>{
   if(signal.aborted)throw Error("Authorization canceled");
   // Native code owns the exchange result and private view. Guest receives only status.
   const result=await host.redeemSchoolSession({flowId:pairing.flowId,verifier:pairing.verifier,...(resumeSupported?{protectSession:protectSession()}:{})});
   if(!["waiting","expired","unavailable","authorized"].includes(result?.state)||Object.hasOwn(result,"customToken"))
    throw Error("Invalid native admission");
   return {state:result.state,admitted:result.admitted===true};
  },
  rollbackSession:async()=>{
   if((await host.cancelSchoolAdmission())?.closed!==true)throw Error("Workspace cleanup incomplete");
  },
  observeSessionEnded:async callback=>{
   const listener=await host.addListener("privateSessionEnded",event=>{protectControl.checked=false;callback(event);});
   return ()=>listener.remove();
  }
 });
 if(kind==="android"&&info.passwordSignInSupported===true){
  const remember=document.querySelector("#pilot-persistent-enroll"),rememberOption=document.querySelector("#pilot-persistent-option");
  const resumeButton=document.querySelector("#pilot-persistent-signin"),forgetButton=document.querySelector("#pilot-persistent-forget"),resumeStatus=document.querySelector("#pilot-persistent-status");
  let persistentAvailable=false,persistentTurn=0;
  const refreshPersistent=async()=>{
   const turn=++persistentTurn;
   if(!info.persistentResumeSupported)return;
   try{
    const state=await host.persistentResumeStatus();
    if(turn!==persistentTurn)return;
    persistentAvailable=state?.available===true;
    rememberOption.hidden=!persistentAvailable||state?.saved===true;
    resumeButton.hidden=!persistentAvailable||state?.saved!==true;
    forgetButton.hidden=state?.saved!==true;
    if(!persistentAvailable&&state?.saved===true)resumeStatus.textContent="Biometric sign-in is unavailable. You can forget this device key or use ordinary sign-in.";
   }catch{if(turn===persistentTurn){persistentAvailable=false;rememberOption.hidden=true;resumeButton.hidden=true;}}
  };
  const passwordButton=document.createElement("button"),status=document.createElement("p");
  passwordButton.type="button";passwordButton.textContent="Sign in with email and password";
  passwordButton.style.cssText="display:block;width:100%;min-height:44px;margin-top:1rem";
  status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  root.prepend(passwordButton,status);
  const idle=()=>["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state);
  resumeButton.addEventListener("click",async()=>{
   if(!persistentAvailable||root.inert||!idle())return;
   ++persistentTurn;passwordBusy=true;syncShell();resumeButton.disabled=true;forgetButton.disabled=true;
   resumeStatus.textContent="Checking saved device access…";
   try{
    const result=await host.resumePersistentSession();
    resumeStatus.textContent=result?.state==="authorized"?"Account connected.":"Biometric sign-in did not finish. Retry or use ordinary sign-in.";
   }catch{resumeStatus.textContent="Biometric sign-in unavailable. Use ordinary sign-in.";}
   finally{passwordBusy=false;syncShell();resumeButton.disabled=false;forgetButton.disabled=false;}
  });
  forgetButton.addEventListener("click",async()=>{
   if(root.inert||!idle())return;
   ++persistentTurn;biometricBusy=true;syncShell();forgetButton.disabled=true;
   try{
    if((await host.forgetPersistentResume())?.forgotten===true)resumeStatus.textContent="Saved device sign-in removed.";
   }catch{resumeStatus.textContent="Unable to remove saved device sign-in. Retry.";}
   finally{biometricBusy=false;syncShell();forgetButton.disabled=false;await refreshPersistent();}
  });
  void refreshPersistent();
  passwordButton.addEventListener("click",async()=>{
   if(passwordBusy||root.inert||!idle()){status.textContent="Finish or cancel the current sign-in first.";return;}
   passwordBusy=true;syncShell();status.textContent="Opening secure Android sign-in…";
   try{
    const result=await host.signInWithPassword({protectSession:protectSession(),rememberDevice:persistentAvailable&&remember.checked&&!rememberOption.hidden});
    const messages={
     authorized:"Account connected.",
     canceled:"Sign-in canceled. You can try again.",
     interrupted:"Sign-in was interrupted when the app left the foreground. Return here and try again.",
     "sign-in-finishing":"The previous Firebase request is still finishing safely. Try again shortly; do not enter your password repeatedly.",
     "request-timeout":"Sign-in took too long. Your workspace was not opened. Check your connection and try again.",
     "network-error":"Could not reach Firebase. Check Wi-Fi or mobile data and try again.",
     "workspace-unavailable":"Firebase authentication succeeded but the private workspace did not open. Try again or use the website.",
     "credentials-rejected":"Email or password not accepted. Use your existing password or reset it on the Adminerva sign-in page.",
     "verification-required":"Firebase accepted sign-in but Adminerva could not verify your account. Check email verification.",
     "additional-verification":"Firebase requires additional account verification that this Android sign-in does not yet support. Use the website; do not reset your password.",
     "firebase-configuration":"Android Firebase authentication configuration was rejected. Use the website and report this message.",
     "request-rejected":"Firebase rejected the Android sign-in request (not necessarily your password). Report this message.",
     "account-disabled":"This Firebase account is disabled. Contact your administrator.",
     "admission-unavailable":"Firebase sign-in succeeded, but Adminerva could not authorize the app workspace.",
     "not-enabled":"Android password access is not enabled for this account yet.",
     "rate-limited":"Too many sign-in attempts. Try again later.",
     unavailable:"Could not open your school workspace. Check your connection and try again."
    };
    status.textContent=Object.hasOwn(messages,result?.state)?messages[result.state]:messages.unavailable;
   }catch{status.textContent="School sign-in could not finish. Try again.";}
   finally{passwordBusy=false;syncShell();}
  });
  await host.addListener("privateSessionEnded",()=>{protectControl.checked=false;remember.checked=false;status.textContent="School session closed. Sign in again with the same account to recover saved work.";void refreshPersistent();});
 }
 if(typeof info.version==="string"&&/^\d+\.\d+\.\d+$/.test(info.version)){
  const version=document.createElement("p");version.className="mobile-school-build";version.textContent=(kind==="android"?"Android":"iOS")+" · v"+info.version;notice.before(version);
 }
 notice.textContent=kind==="android"?"Sign in with your Adminerva account. Access is subject to your school's availability.":"Restricted school pilot. Only approved test accounts may sign in.";
 if(info.nativeBadgeSupported===true){
  const badge=document.querySelector("#pilot-badge"),status=document.querySelector("#pilot-badge-status");
  badge.hidden=false;
  badge.addEventListener("click",async()=>{
   if(root.inert||!["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state)){
    status.textContent="Finish or cancel sign-in first.";return;
   }
   badge.disabled=true;
   try{
    const result=await host.configureUnreadBadge();
    status.textContent=result?.opened===true?"Allow badges in your device notification settings. This does not enable background push alerts.":"Badge permission unavailable.";
   }catch{status.textContent="Badge settings unavailable.";}
   finally{badge.disabled=false;}
  });
 }
 if(info.biometricTestReady===true){
  const button=document.querySelector("#pilot-biometric-test"),status=document.querySelector("#pilot-biometric-status");
  button.hidden=false;
  status.textContent="Optional device verification test. You must still sign in to your Adminerva account.";
  button.addEventListener("click",async()=>{
   if(root.inert||!["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state)){
    status.textContent="Finish or cancel sign-in first.";return;
   }
   biometricBusy=true;button.disabled=true;syncShell();
   try{
    const result=await host.testDeviceBiometrics();
    status.textContent=result?.state==="verified"?"Device verification passed. Adminerva sign-in is still required.":"Device verification was not completed. Use ordinary sign-in.";
   }catch{status.textContent="Device verification unavailable. Use ordinary sign-in.";}
   finally{biometricBusy=false;button.disabled=false;syncShell();}
  });
 }
 if(kind==="android"&&info.nativePushConnectionTest===true){
  const button=document.querySelector("#pilot-push-test"),status=document.querySelector("#pilot-push-test-status");
  button.hidden=false;
  status.textContent="Temporary Firebase connection test; no school account or background alerts are connected.";
  button.addEventListener("click",async()=>{
   if(root.inert||!["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state)){
    status.textContent="Finish or cancel sign-in first.";return;
   }
   // Reuse the existing mutually exclusive device diagnostic busy state.
   biometricBusy=true;button.disabled=true;syncShell();
   try{
    const result=await host.testNativePushConnection();
    const messages={passed:"FCM registration and cleanup passed. Background alerts remain disabled.",cleaned:"Unfinished test registration removed. Run the test again if needed.",
     "permission-required":"Allow device notifications in badge settings first.",
     "cleanup-pending":"The test did not confirm cleanup. Retry the test control to finish cleanup; if it is still running, reopen the development app.",
     "configuration-error":"Firebase configuration differs from this school-pilot build.",canceled:"Test canceled.",unavailable:"The connection test was not completed."};
    status.textContent=Object.hasOwn(messages,result?.state)?messages[result.state]:messages.unavailable;
   }catch{status.textContent="Connection test unavailable.";}
   finally{biometricBusy=false;button.disabled=false;syncShell();}
  });
 }
 if(kind==="ios"&&info.testFlightEnabled===true){
  const button=document.querySelector("#pilot-update"),status=document.querySelector("#pilot-update-status");
  button.hidden=false;button.textContent="TestFlight updates";
  button.addEventListener("click",async()=>{
   if(root.inert||!["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state)){
    status.textContent="Finish or cancel sign-in before updating.";return;
   }
   button.disabled=true;updateBusy=true;syncShell();
   try{
    status.textContent="Use TestFlight to install the newest build available to your invited account. Save work and sign out first.";
    if((await host.openPilotTestFlight())?.opened!==true)throw Error("Unavailable");
   }catch{status.textContent="Open TestFlight directly from your device. Use your existing invitation.";}
   finally{button.disabled=false;updateBusy=false;syncShell();}
  });
 }
 if(kind==="android"&&info.pilotUpdateEnabled===true){
  const button=document.querySelector("#pilot-update"),cancel=document.querySelector("#pilot-update-cancel"),status=document.querySelector("#pilot-update-status");
  let running=false,blocked=true,refreshGeneration=0;
  const idle=()=>["idle","canceled","expired","unavailable","error"].includes(mounted.controller.getStatus().state);
  async function refresh(){
   const generation=++refreshGeneration;
   let nextBlocked=true;
   try{nextBlocked=(await host.pilotUpdateStatus()).blocked!==false;}catch{}
   if(generation!==refreshGeneration)return;
   blocked=nextBlocked;updateBlocked=blocked;updateBusy=running;syncShell();
   button.disabled=running||blocked;cancel.hidden=!blocked||running;
   if(blocked&&!running)status.textContent="Finish or cancel the pending system update before signing in.";
  }
  button.hidden=false;
  async function act(action){
   if(running||passwordBusy||biometricBusy||!idle()){status.textContent="Finish or cancel sign-in before updating.";return;}
   ++refreshGeneration;running=true;updateBusy=true;syncShell();button.disabled=true;cancel.hidden=true;
   status.textContent="Checking update…";
   try{
    const result=await action();
    const messages={current:"Adminerva is up to date.",declined:"Update canceled.",idle:"Pending update cleared.",blocked:"Another update or school activity is pending.","installer-pending":"Follow Android’s installation prompt.","permission-required":"Allow installation for Adminerva in Android settings, then check again.",unsupported:"In-app updates are unavailable on this device.",unavailable:"Update could not be verified. Try again."};
    status.textContent=messages[result?.state]||messages.unavailable;
   }catch{status.textContent="Update could not finish. Try again.";}
   finally{running=false;await refresh();}
  }
  button.addEventListener("click",()=>void act(()=>host.checkPilotUpdate()));
  cancel.addEventListener("click",()=>void act(()=>host.cancelPilotUpdate()));
  await app.addListener("appStateChange",event=>{if(event.isActive)void refresh();});
  await refresh();
 }
}
void main().catch(()=>{notice.textContent="School sign-in is unavailable on this device. Use Adminerva in your browser.";root.replaceChildren();});
