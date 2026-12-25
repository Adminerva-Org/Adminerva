/** Decorative cold-entry branding only; never controls auth, readiness or routing. */
export const STARTUP_KEY = "adminerva.signature-startup.v1";
export const ENTRY_PAGES = new Set(["", "index.html", "login.html", "teacher-home.html",
  "student-home.html", "guest-home.html", "school-admin.html", "platform-operations.html"]);
export function shouldPlayStartup({page="",mobileShell=false,clientKind="",seen=false,
  navigationType="",reducedMotion=false,saveData=false,slowConnection=false,offline=false,
  hidden=false,embedded=false,interacted=false,late=false}={}) {
  return !seen && navigationType!=="reload" && navigationType!=="back_forward" &&
    !reducedMotion && !hidden && !embedded && !interacted && !late &&
    (mobileShell || (ENTRY_PAGES.has(page) && !["android","ios"].includes(clientKind) &&
      !saveData && !slowConnection && !offline));
}
export function mountStartupBrand(win=window,doc=document) {
  if(!doc.body || doc.getElementById("av-signature-startup")) return;
  const mobileShell=doc.body.classList.contains("mobile-school-shell");
  const page=win.location.pathname.split("/").pop();
  const clientKind=win.adminervaClient?.kind || "";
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
    offline:win.navigator.onLine===false,hidden:doc.hidden,embedded:win.top!==win.self,interacted,late})) {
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
  // Normal browser visits stay quiet until the user explicitly enables sound.
  // Native app entry can request the original soundtrack, subject to media policy.
  const preferSound=mobileShell||clientKind==="desktop";
  video.muted=!preferSound;video.defaultMuted=!preferSound;video.playsInline=true;video.preload="auto";
  if(!preferSound)video.setAttribute("muted","");
  video.setAttribute("playsinline","");
  video.setAttribute("aria-hidden","true");video.disablePictureInPicture=true;
  video.style.cssText="display:block;width:min(100vw,100vh,1440px);height:min(100vw,100vh,1440px);object-fit:contain;max-width:100%;max-height:100%";
  const skip=doc.createElement("button");
  skip.type="button";skip.textContent="Skip intro";
  skip.style.cssText="position:absolute;right:calc(16px + env(safe-area-inset-right, 0px));bottom:calc(16px + env(safe-area-inset-bottom, 0px));min-height:48px;padding:0 18px;border:1px solid #76dce8;border-radius:999px;background:#10263d;color:#fff;font:600 14px system-ui,sans-serif;cursor:pointer";
  const sound=doc.createElement("button");
  sound.type="button";
  sound.style.cssText=skip.style.cssText.replace("right:calc(16px + env(safe-area-inset-right, 0px))","left:calc(16px + env(safe-area-inset-left, 0px))");
  const syncSound=()=>{sound.textContent=video.muted?"Play sound":"Mute sound";};
  syncSound();
  overlay.append(video,skip,sound);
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
  const keyboard=event=>{
    if(!visible||event.key==="Escape"){finish();return;}
    if(event.key==="Tab"){
      event.preventDefault();
      (doc.activeElement===sound?skip:doc.activeElement===skip?sound:event.shiftKey?skip:sound).focus();
      return;
    }
    if(event.target===sound||event.target===skip)return;
    finish();
  };
  const focus=event=>{if(!overlay.contains(event.target))finish();};
  const motionChanged=event=>{if(event.matches)finish();};
  win.addEventListener("pagehide",leave,{once:true});
  doc.addEventListener("visibilitychange",visibility);
  doc.addEventListener("pointerdown",interact,true);
  doc.addEventListener("keydown",keyboard,true);
  doc.addEventListener("focusin",focus,true);
  motion.addEventListener?.("change",motionChanged);
  skip.addEventListener("click",()=>finish());
  overlay.addEventListener("click",event=>{if(event.target===overlay||event.target===video)finish();});
  sound.addEventListener("click",()=>{
    if(done||!visible)return;
    if(!video.muted){video.muted=true;syncSound();return;}
    video.muted=false;syncSound();
    // Only a deliberate button activation requests audio in ordinary browsers.
    try{Promise.resolve(video.play()).catch(()=>{if(!done){video.muted=true;syncSound();}});}
    catch{if(!done){video.muted=true;syncSound();}}
  });
  video.addEventListener("playing",()=>{
    if(done||visible)return;
    if(doc.hidden||motion.matches||win.navigator.userActivation?.hasBeenActive===true||
       (doc.activeElement && doc.activeElement!==doc.body && doc.activeElement!==doc.documentElement)){finish();return;}
    visible=true;mark();win.clearTimeout(startTimer);
    overlay.inert=false;overlay.removeAttribute("aria-hidden");
    overlay.style.opacity="1";overlay.style.pointerEvents="auto";
  });
  video.addEventListener("ended",()=>finish());
  video.addEventListener("error",()=>finish());
  video.addEventListener("waiting",()=>{if(visible)finish();});
  // Never hold the interface for a late or stalled video.
  startTimer=win.setTimeout(()=>finish(),1200);
  hardTimer=win.setTimeout(()=>finish(),5500);
  video.src=new URL("../../assets/adminerva-startup.mp4",import.meta.url).href;
  const play=()=>{try{return Promise.resolve(video.play());}catch(error){return Promise.reject(error);}};
  play().catch(()=>{
    if(done)return;
    // Exactly one muted retry if the native/desktop host rejects audible autoplay.
    if(video.muted){finish();return;}
    video.muted=true;video.defaultMuted=true;video.setAttribute("muted","");syncSound();
    play().catch(()=>finish());
  });
}
// Web loader owns invocation after its early interaction guard; local mobile shell invokes directly.
if(typeof window!=="undefined"&&typeof document!=="undefined"&&document.body?.classList.contains("mobile-school-shell")) {
  try{mountStartupBrand();}catch{} // Optional branding must never stop the application.
}
