/** Decorative cold-entry branding only; never controls auth, readiness or routing. */
export const STARTUP_KEY = "adminerva.signature-startup.v1";
export const ENTRY_PAGES = new Set(["", "index.html", "login.html", "teacher-home.html",
  "student-home.html", "guest-home.html", "school-admin.html", "platform-operations.html"]);
export function shouldPlayStartup({page="",mobileShell=false,clientKind="",seen=false,
  navigationType="",reducedMotion=false,saveData=false,slowConnection=false,offline=false,
  hidden=false,embedded=false,interacted=false,late=false,desktopSuppressed=false}={}) {
  return !seen && navigationType!=="reload" && navigationType!=="back_forward" &&
    !reducedMotion && !hidden && !embedded && !interacted && !late && !desktopSuppressed &&
    (mobileShell || (ENTRY_PAGES.has(page) && !["android","ios"].includes(clientKind) &&
      !saveData && !slowConnection && !offline));
}
export function mountStartupBrand(win=window,doc=document) {
  if(!doc.body || doc.getElementById("av-signature-startup")) return;
  const mobileShell=doc.body.classList.contains("mobile-school-shell");
  const page=win.location.pathname.split("/").pop();
  const clientKind=win.adminervaClient?.kind || "";
  const desktopSuppressed=clientKind==="desktop"&&win.adminervaClient?.startupBranding===false;
  if(!mobileShell && (!ENTRY_PAGES.has(page) || ["android","ios"].includes(clientKind))) return;
  const motion=win.matchMedia("(prefers-reduced-motion: reduce)");
  let storage,seen;
  try { storage=win.sessionStorage; seen=storage.getItem(STARTUP_KEY)==="1"; }
  catch { return; } // Without a reliable session marker, never replay on navigation.
  const mark=()=>{try{storage.setItem(STARTUP_KEY,"1");}catch{}};
  const nav=win.performance?.getEntriesByType?.("navigation")?.[0]?.type;
  const connection=win.navigator.connection;
  const interacted=win.navigator.userActivation?.hasBeenActive===true ||
    Boolean(doc.activeElement && doc.activeElement!==doc.body && doc.activeElement!==doc.documentElement);
  const late=(win.performance?.now?.() ?? 0)>1500;
  if(!shouldPlayStartup({page,mobileShell,clientKind,seen,navigationType:nav,
    reducedMotion:motion.matches,saveData:connection?.saveData===true,
    slowConnection:["slow-2g","2g"].includes(connection?.effectiveType),
    offline:win.navigator.onLine===false,hidden:doc.hidden,embedded:win.top!==win.self,interacted,late,desktopSuppressed})) {
    mark(); return; // The existing static brand stays visible.
  }
  // Keep the ordinary page and every readiness/auth check running underneath.
  // Do not reveal a blank overlay while downloading or decoding.
  const overlay=doc.createElement("div");
  overlay.id="av-signature-startup";
  overlay.inert=true;
  overlay.setAttribute("aria-hidden","true");
  overlay.style.cssText="position:fixed;inset:0;z-index:10060;display:grid;place-items:center;background:#061323;opacity:0;pointer-events:none;overflow:hidden";
  const video=doc.createElement("video");
  // Request the original soundtrack on every eligible startup. Respect host autoplay policy.
  video.muted=false;video.defaultMuted=false;video.playsInline=true;video.preload="auto";
  video.controls=false;
  video.setAttribute("playsinline","");
  video.setAttribute("aria-hidden","true");video.disablePictureInPicture=true;video.disableRemotePlayback=true;
  video.style.cssText="display:block;width:min(100vw,100vh,1440px);height:min(100vw,100vh,1440px);object-fit:contain;max-width:100%;max-height:100%";
  overlay.append(video);
  doc.body.append(overlay);
  let done=false,visible=false;
  let startTimer,hardTimer;
  function finish(remember=true){
    if(done)return;
    done=true;if(remember)mark();
    win.clearTimeout(startTimer);win.clearTimeout(hardTimer);
    win.removeEventListener("pagehide",leave);
    doc.removeEventListener("visibilitychange",visibility);
    doc.removeEventListener("pointerdown",interact,true);
    doc.removeEventListener("keydown",keyboard,true);
    doc.removeEventListener("focusin",focus,true);
    motion.removeEventListener?.("change",motionChanged);
    overlay.remove();
    // Failure in a media implementation must never leave the page covered.
    try{video.pause();video.removeAttribute("src");video.load();}catch{}
  }
  const leave=event=>finish(visible||event.persisted===true);
  const visibility=()=>{if(doc.hidden)finish();};
  const interact=()=>{if(!visible)finish();};
  const keyboard=()=>{if(!visible)finish();};
  const focus=event=>{if(!overlay.contains(event.target))finish();};
  const motionChanged=event=>{if(event.matches)finish();};
  win.addEventListener("pagehide",leave,{once:true});
  doc.addEventListener("visibilitychange",visibility);
  doc.addEventListener("pointerdown",interact,true);
  doc.addEventListener("keydown",keyboard,true);
  doc.addEventListener("focusin",focus,true);
  motion.addEventListener?.("change",motionChanged);
  video.addEventListener("playing",()=>{
    if(done||visible)return;
    if(doc.hidden||motion.matches||win.navigator.userActivation?.hasBeenActive===true||
       (doc.activeElement && doc.activeElement!==doc.body && doc.activeElement!==doc.documentElement)){finish();return;}
    visible=true;mark();win.clearTimeout(startTimer);
    // Decorative only: no focusable controls, no tap-to-dismiss, no forced focus.
    overlay.inert=false; // Capture pointer input without exposing decorative content to AT.
    overlay.style.opacity="1";overlay.style.pointerEvents="auto";
    // Give the full clip its own bounded playback window after decoding begins.
    hardTimer=win.setTimeout(()=>finish(),5500);
  });
  video.addEventListener("ended",()=>finish());
  video.addEventListener("error",()=>finish());
  video.addEventListener("waiting",()=>{if(visible)finish();});
  // Never hold the interface for a late or stalled video.
  startTimer=win.setTimeout(()=>finish(),1200);
  video.src=new URL("../../assets/adminerva-startup.mp4",import.meta.url).href;
  const play=()=>{try{return Promise.resolve(video.play());}catch(error){return Promise.reject(error);}};
  play().catch(()=>{
    if(done)return;
    // Exactly one muted retry if the browser or native host rejects audible autoplay.
    if(video.muted){finish();return;}
    video.muted=true;video.defaultMuted=true;video.setAttribute("muted","");
    play().catch(()=>finish());
  });
}
// Web loader owns invocation after its early interaction guard; local mobile shell invokes directly.
if(typeof window!=="undefined"&&typeof document!=="undefined"&&document.body?.classList.contains("mobile-school-shell")) {
  try{mountStartupBrand();}catch{} // Optional branding must never stop the application.
}
