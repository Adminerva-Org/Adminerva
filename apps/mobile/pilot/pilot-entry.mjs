import {Capacitor,registerPlugin} from "./capacitor-core.js";
import {createMobileHost} from "./mobile-host.mjs";
const byId=id=>document.getElementById(id);
const profile=byId("profile"),browser=byId("browser"),refresh=byId("refresh"),resume=byId("resume"),browserStatus=byId("browser-status");
async function boot(){
 const host=createMobileHost({capacitor:Capacitor,app:registerPlugin("App"),host:registerPlugin("AdminervaPilotHost")});
 let busy=false;
 async function probe(){
  if(busy)return;
  busy=true;refresh.disabled=true;
  try{
   const info=await host.capabilities();
   profile.textContent=(info.kind==="ios"?"iOS":"Android")+": "+(info.profileSupported?"Separate native profile API is available. Account isolation is not yet verified.":"Separate native profiles are unavailable. Private sign-in will remain blocked.");
  }catch{profile.textContent="Device capability could not be verified. Private sign-in remains blocked.";}
  finally{busy=false;refresh.disabled=false;}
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
 browser.disabled=false;await probe();
}
void boot().catch(()=>{profile.textContent="Native host is unavailable. No school sign-in is permitted.";});
