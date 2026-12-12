import {fetchNativeReleaseIndex} from "./native-release-index.mjs?v=20261130-1";
import {detectDownloadPlatform,getInstallHint} from "./downloads-platform.mjs?v=20261123-1";
const nav=navigator;
const device=detectDownloadPlatform(nav.userAgent,nav.platform,nav.maxTouchPoints||0);
const standalone=()=>window.matchMedia?.("(display-mode: standalone)")?.matches===true||nav.standalone===true;
const installButton=document.getElementById("downloadInstallButton");
const installHint=document.getElementById("downloadInstallHint");
const installStatus=document.getElementById("downloadInstallStatus");
const installHeading=document.getElementById("downloadInstallHeading");
let installEvent=null;
function updateInstall(){
 if(!installHint)return;
 installHint.textContent=getInstallHint(device,{standalone:standalone(),installPrompt:!!installEvent});
 installButton.hidden=standalone()||!installEvent;
 if(standalone())installHeading.textContent="Adminerva web experience installed";
}
document.querySelector('[data-platform="'+device+'"]')?.setAttribute("data-recommended","true");
const guide={windows:"desktop-instructions",macos:"desktop-instructions",android:"android-instructions",ios:"ios-instructions"}[device];
if(guide)document.getElementById(guide)?.setAttribute("data-recommended","true");
window.addEventListener("beforeinstallprompt",event=>{
 // The browser alone decides whether installation is available.
 event.preventDefault();
 installEvent=event;
 updateInstall();
});
installButton?.addEventListener("click",async()=>{
 if(!installEvent)return;
 const event=installEvent;
 installEvent=null;
 installButton.hidden=true;
 try{
  await event.prompt();
  const choice=await event.userChoice;
  installStatus.textContent=choice?.outcome==="accepted"
   ?"Your browser accepted the installation request. Follow any remaining browser prompts."
   :"Installation was not completed. You can still open Adminerva in your browser.";
 }catch{
  installStatus.textContent="Installation is unavailable from this browser. Use the instructions below or open Adminerva on the web.";
 }
 updateInstall();
});
window.addEventListener("appinstalled",()=>{
 installEvent=null;
 installStatus.textContent="Adminerva's web experience was installed. Native Companion features are not included.";
 updateInstall();
});
updateInstall();

const signedAndroidArtifact=document.getElementById("signedAndroidArtifact");
if(signedAndroidArtifact){
 const expires=Date.parse(signedAndroidArtifact.dataset.expires);
 if(!Number.isFinite(expires)||Date.now()>=expires){
  signedAndroidArtifact.removeAttribute("href");
  signedAndroidArtifact.textContent="Signed APK package expired";
  document.getElementById("signedAndroidArtifactNote").textContent="The temporary GitHub artifact is no longer available. Use the web version until a verified release is listed.";
 }
}

async function renderOfficialDownloads(){
 const status=document.getElementById("nativeReleaseStatus");
 if(!status)return;
 try{
  const releases=await fetchNativeReleaseIndex();
  for(const [platform,release] of Object.entries(releases)){
   const slot=document.querySelector('[data-official-release="'+platform+'"]');
   if(!slot)continue;
   const heading=document.createElement("p");
   heading.textContent="Official release · v"+release.version;
   const children=[heading];
   for(const asset of release.assets){
    const a=document.createElement("a");
    a.className="downloads-preview-link";
    a.href=asset.url;
    a.textContent="Download "+(platform==="macos"?(asset.arch==="arm64"?"Apple Silicon":"Intel"):platform==="windows"?"Windows x64":"Android APK");
    a.rel="noopener noreferrer";
    const details=document.createElement("details");
    const summary=document.createElement("summary");summary.textContent="SHA-256 checksum";
    const hash=document.createElement("p");hash.textContent=asset.sha256;hash.style.overflowWrap="anywhere";
    details.append(summary,hash);
    children.push(a,details);
   }
   slot.replaceChildren(...children);
  }
  status.textContent=Object.keys(releases).length?"Official downloads are listed above where available.":"Permanent official downloads are not yet listed. Signed Android availability is shown on its platform card.";
 }catch{
  status.textContent="Official download status is temporarily unavailable. Use the web version or try again later.";
 }
}
void renderOfficialDownloads();
