/** Read-only proof that GitHub Pages serves this checkout's public release. */
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";

const base="https://adminerva-org.github.io/Adminerva/";
const pages=[
  ["index.html",["av-public-hero","wiki.html#school-setup","data-home-stable"]],
  ["login.html",['id="loginForm"','id="googleLoginBtn"']],
  ["enroll.html",['id="pe-form"','id="pe-student-email"']],
  ["wiki.html",['id="school-setup"',"teacher-accounts.html"]],
  ["school-academic-configuration.html",['data-page="academic-config"','id="ac-status"']],
  ["student-practice.html",['id="practiceApp"','js/student/practice-game.mjs']],
  ["guest-home.html",['data-home-experience="guest"','avx-explore-home','id="guest-account-request"','data-home-stable','css/home-layout.css']],
  ["student-home.html",['data-home-experience="student"','js/core/home-pulse.mjs','data-home-stable']],
  ["teacher-home.html",['data-home-experience="teacher"','js/core/home-pulse.mjs','data-home-stable']],
  ["school-admin.html",['data-page="overview"','id="adminOverviewStatus"','data-home-stable']],
  ["owner-schools.html",['data-home-experience="platform"','data-home-stable','id="owner-content"','id="owner-status"',"id=\"owner-registry-reload\""]],
  ["school-enrollment.html",['data-page="enrollment"','id="en-register-form"']],
  ["reclaim-inbox.html",['id="reclaimRefresh"','js/repo-review/reclaim-inbox.mjs']],
  ["platform-operations.html",["id=\"opc-integrations\"","id=\"opc-visuals\"","id=\"opc-billing-metrics\"","id=\"opc-action-filter\"","id=\"opc-executive-report\"","id=\"opc-acceptance\"","id=\"opc-owner-filter\"","id=\"opc-reminder-report-load\"","id=\"opc-review-age-summary\"","id=\"opc-evidence-dialog\"","id=\"opc-continuity-summary\"","id=\"opc-prevention-queue\"","id=\"opc-risk-summary\"","id=\"opc-reliability-history\"","id=\"opc-review-metrics\"","id=\"opc-reminder-tools\"","id=\"opc-specialized-tools\"","id=\"opc-readiness-evidence\""]],
  ["platform-logs.html",["id=\"pl-investigation-target\"","id=\"pl-retry-directory\"","id=\"pl-manage-account\"","js/core/platform-logs.mjs"]],
  ["system-users.html",["id=\"pu-stat-total\"","id=\"pu-page-label\""]],
  ["admin-analytics.html",["id=\"legacy-monitoring\"","id=\"pilot-research\""]],
  ["agency-headquarters.html",["id=\"ah-queue-summary\"","id=\"ah-detail\""]],
  ["patch-notes.html",["id=\"patchOverview\"","id=\"patchList\""]],
  ["platform-governance.html",['id="pg-title"','id="pg-rows"','id="pg-load"','id="pg-tool-picker"','id="pg-support-tab"','id="pg-tool-search"','id="pg-maintenance-boundary"','id="pg-workspace-links"']]
];
const assets=["assets/immersive/guide.webp","assets/adminerva-brand-badge-192.png","assets/ui/bell.svg","assets/ui/settings.svg","js/core/notifications.mjs","js/core/notification-routing.mjs","js/core/notification-history.mjs","js/core/notification-visibility.mjs","js/core/native-notification-badge.mjs","js/core/announcement-notification-feed.mjs","js/core/staff-role.mjs","js/core/staff-session.mjs","js/student/practice-game.mjs","css/practice-game-hub.css","css/home-layout.css","css/first-paint.css","css/experience-mode.css","js/core/experience-mode.mjs","css/playground-workspace.css","js/core/workspace-experience-preference.mjs","css/adminerva-ui.css","css/public-shell.css","css/public-enrollment.css","css/documentation.css","js/core/public-shell.mjs","js/public/enrollment.mjs","js/core/adminerva-nav.js","js/core/adminerva-loader.js","js/core/startup-brand.mjs","assets/adminerva-startup.mp4","js/core/school-catalog.mjs","js/student/practice.js","js/student/practice-standings.mjs","js/settings/settings-security.js","js/lesson-review/library.js","css/home-experience.css","css/home-showcase.css","js/core/home-experience.mjs","js/core/home-showcase.mjs","js/core/home-pulse.mjs","js/student/assessment-evidence.mjs","js/repo-review/assessment-evidence-review.mjs","js/repo-review/services/reclaim-decision.mjs","js/repo-review/reclaim-inbox.mjs","js/core/platform-operations.mjs","js/core/platform-operations-visuals.mjs","js/core/platform-operations-attention.mjs","css/platform-operations.css","js/core/platform-logs.mjs","css/platform-logs.css","js/core/platform-users.mjs","js/core/owner-school-registry.mjs","css/platform-admin-workflow.css","js/analytics/admin-analytics.mjs","js/analytics/platform-pilot-research.mjs","js/core/agency-headquarters.mjs","css/agency-headquarters.css","js/core/patch-notes.mjs","js/core/navigation-ia.mjs","js/core/session-destination-v4-pilot.mjs","js/core/auth-guard-v4-pilot.js","js/core/platform-governance.mjs"];
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
function manifest(bytes,label){
  let value;try{value=JSON.parse(Buffer.from(bytes).toString("utf8"));}catch{throw Error(label+" is not valid JSON.");}
  if(!value||Array.isArray(value)||typeof value!=="object"||typeof value.version!=="string"||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(value.version))throw Error(label+" has an invalid release version.");
  return value;
}

export async function checkPagesRelease({fetchImpl=globalThis.fetch,readLocal=path=>readFile(new URL("../"+path,import.meta.url)),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now,attempts=30,log=value=>console.log(JSON.stringify(value))}={}){
  if(!Number.isInteger(attempts)||attempts<1||attempts>30)throw Error("Release polling requires 1–30 attempts.");
  const localManifest=await readLocal("site-release.json");
  const expected=manifest(localManifest,"Local site-release.json").version;
  const manifestHash=digest(localManifest);
  const deadline=now()+300000;
  const request=async(path,timeout=15000)=>{
    const url=new URL(path,base);url.searchParams.set("release_check",expected+"-"+now());
    const response=await fetchImpl(url.href,{method:"GET",credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(Math.max(1,timeout))});
    if(response.status!==200)throw Error(path+" returned HTTP "+response.status+"; expected 200.");
    return Buffer.from(await response.arrayBuffer());
  };
  let matched=false,lastReason="Release manifest was not checked.",manifestAttempts=0;
  for(let attempt=1;attempt<=attempts&&now()<deadline;attempt++){
    manifestAttempts=attempt;
    try{
      const liveBytes=await request("site-release.json",Math.min(15000,deadline-now()));
      const live=manifest(liveBytes,"Deployed site-release.json");
      if(live.version===expected&&digest(liveBytes)===manifestHash){matched=true;break;}
      lastReason=live.version===expected?"Deployed manifest SHA-256 differs from this checkout.":"Deployed version is "+live.version+"; expected "+expected+".";
    }catch(error){lastReason=error.message||"Manifest request failed.";}
    log({event:"waiting_for_pages",attempt,expectedVersion:expected,reason:lastReason});
    if(attempt<attempts&&now()<deadline)await sleep(Math.min(10000,deadline-now()));
  }
  if(!matched)throw Error("Pages did not publish version "+expected+" within the bounded polling window ("+manifestAttempts+" attempts). "+lastReason);

  // Independent public reads run together; each request, including its body, has a 15-second deadline.
  const results=await Promise.all([
    ...pages.map(async([path,markers])=>{
      const [deployed,checkout]=await Promise.all([request(path),readLocal(path)]);
      const text=deployed.toString("utf8");
      for(const marker of markers)if(!text.includes(marker))throw Error(path+" is missing expected release content: "+marker);
      const actual=digest(deployed),expectedHash=digest(checkout);
      if(actual!==expectedHash)throw Error(path+" SHA-256 differs from this checkout (expected "+expectedHash+", received "+actual+").");
      return {path,status:200,contentMarkers:true,sha256:actual,matchesCheckout:true,version:expected};
    }),
    ...assets.map(async path=>{
      const [deployed,checkout]=await Promise.all([request(path),readLocal(path)]);
      const actual=digest(deployed),expectedHash=digest(checkout);
      if(actual!==expectedHash)throw Error(path+" SHA-256 differs from this checkout (expected "+expectedHash+", received "+actual+").");
      return {path,status:200,sha256:actual,matchesCheckout:true};
    })
  ]);
  // Recheck the exact manifest after reading the selected files. This detects a changed
  // manifest during verification, not every possible concurrent deployment.
  const finalManifest=await request("site-release.json");
  if(digest(finalManifest)!==manifestHash)throw Error("Deployed manifest changed during release verification.");
  results.push({path:"site-release.json",status:200,sha256:manifestHash,matchesCheckout:true,version:expected});
  const proof={event:"pages_release_verified",base,version:expected,manifestAttempts,verifiedAt:new Date(now()).toISOString(),files:results};
  log(proof);return proof;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  checkPagesRelease().catch(error=>{console.error(JSON.stringify({event:"pages_release_failed",message:error.message}));process.exitCode=1;});
}
