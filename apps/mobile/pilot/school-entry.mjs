import {Capacitor,registerPlugin} from "./capacitor-core.js";
import {mountMobileSignIn} from "./mobile-signin-view.mjs";
import {exchangeMobilePairing} from "./mobile-pairing.mjs";
const root=document.querySelector("#school-signin"),notice=document.querySelector("#notice");
async function main(){
 const kind=Capacitor.getPlatform();
 if(!Capacitor.isNativePlatform()||!["android","ios"].includes(kind)||!Capacitor.isPluginAvailable("AdminervaPilotHost"))throw Error("Native host unavailable");
 const host=registerPlugin("AdminervaPilotHost"),app=registerPlugin("App");
 const info=await host.capabilities();
 if(info?.platform!==kind||info.protocol!==1||info.privateSessionReady!==true)throw Error("Unsupported device");
 await mountMobileSignIn(root,{
  kind,app,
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
   const result=await host.redeemSchoolSession({flowId:pairing.flowId,verifier:pairing.verifier});
   if(!["waiting","expired","unavailable","authorized"].includes(result?.state)||Object.hasOwn(result,"customToken"))
    throw Error("Invalid native admission");
   return {state:result.state,admitted:result.admitted===true};
  },
  rollbackSession:async()=>{
   if((await host.cancelSchoolAdmission())?.closed!==true)throw Error("Workspace cleanup incomplete");
  },
  observeSessionEnded:async callback=>{
   const listener=await host.addListener("privateSessionEnded",callback);
   return ()=>listener.remove();
  }
 });
 notice.textContent="Restricted school pilot. Only approved test accounts may sign in.";
}
void main().catch(()=>{notice.textContent="School sign-in is unavailable on this device. Use Adminerva in your browser.";root.replaceChildren();});
