import {Capacitor,registerPlugin} from "./capacitor-core.js";
import {createMobileHost} from "./mobile-host.mjs";
const byId=id=>document.getElementById(id);
const profile=byId("profile"),browser=byId("browser"),refresh=byId("refresh"),resume=byId("resume"),browserStatus=byId("browser-status");
const isolation=byId("isolation"),isolationStatus=byId("isolation-status");
const grantTest=byId("grant-test"),grantStatus=byId("grant-status");
async function boot(){
 const host=createMobileHost({capacitor:Capacitor,app:registerPlugin("App"),host:registerPlugin("AdminervaPilotHost")});
 let busy=false,testing=false,profileSupported=false;
 async function probe(){
  if(busy)return;
  busy=true;refresh.disabled=true;
  try{
   const info=await host.capabilities();
   profileSupported=info.profileSupported;
   profile.textContent=(info.kind==="ios"?"iOS":"Android")+": "+(info.profileSupported?"Separate native profile API is available. Account isolation is not yet verified.":"Separate native profiles are unavailable. Private sign-in will remain blocked.");
  }catch{profileSupported=false;profile.textContent="Device capability could not be verified. Private sign-in remains blocked.";}
  finally{busy=false;refresh.disabled=false;isolation.disabled=grantTest.disabled=testing||!profileSupported;}
 }
 await host.app.addListener("appStateChange",({isActive}={})=>{
  if(isActive===true){resume.textContent="Returned to Adminerva. Checking device again.";void probe();}
 });
 refresh.addEventListener("click",()=>void probe());
 browser.addEventListener("click",async()=>{
  browser.disabled=true;
  try{await host.openBrowserTest();browserStatus.textContent="System browser opened. Return to Adminerva.";}
  catch{browserStatus.textContent="Could not open system browser. Try again.";}
  finally{browser.disabled=false;}
 });
 isolation.addEventListener("click",async()=>{
  if(testing||!profileSupported)return;
  testing=true;isolation.disabled=grantTest.disabled=true;
  isolationStatus.textContent="Testing two isolated storage profiles…";
  try{
   const result=await host.testIsolation();
   isolationStatus.textContent=result.state==="passed"?"Synthetic local-storage isolation passed. School sign-in remains disabled.":result.state==="unsupported"?"Separate profiles are unsupported. School sign-in remains disabled.":"Isolation could not be verified. School sign-in remains disabled.";
  }catch{isolationStatus.textContent="Isolation check could not finish. Try again.";}
  finally{testing=false;isolation.disabled=grantTest.disabled=!profileSupported;}
 });
 grantTest.addEventListener("click",async()=>{
  if(testing||!profileSupported)return;
  testing=true;isolation.disabled=grantTest.disabled=true;
  grantStatus.textContent="Checking native sign-in message transport…";
  try{
   const result=await host.testGrantBridge();
   grantStatus.textContent=result.state==="passed"?"Synthetic one-use grant checks passed. School sign-in remains disabled.":result.state==="unsupported"?"Native grant messaging is unsupported on this device.":"Native grant checks failed. School sign-in remains disabled.";
  }catch{grantStatus.textContent="Grant test could not finish. Try again.";}
  finally{testing=false;isolation.disabled=grantTest.disabled=!profileSupported;}
 });
 browser.disabled=false;await probe();
}
void boot().catch(()=>{profile.textContent="Native host is unavailable. No school sign-in is permitted.";});
