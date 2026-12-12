/** Public-safe header; an explicit Home link may request the verified shared shell. */
const root=document.getElementById("adminerva-public-nav");
if(root){
  const page=root.dataset.page||"home";
  const guestControls=root.dataset.guestControls==="true";
  const links=[
    ["home","Home","index.html"],
    ["enrollment","Enrollment","enroll.html"],
    ["explore","Explore","guest-home.html"],
    ["downloads","Download","downloads.html"],
    ["opportunities","Opportunities","opportunities.html"],
    ["pulse","Pulse","pulse.html"],
    ["wiki","Help & guides","wiki.html"],
    ["updates","What's new","patch-notes.html"]
  ];
  const linkMarkup=links.map(([id,label,href])=>
    `<a href="${href}"${page===id?' aria-current="page"':""}>${label}</a>`
  ).join("");
  const guestButton=guestControls?'<button id="guest-signout" type="button" hidden>Sign out</button>':"";
  const action=page==="login"
    ?'<a href="index.html">Back to home</a>'
    :'<a class="av-public-shell__cta" href="login.html?continue=1" data-workspace-return>Sign in →</a>';
  root.innerHTML=`
    <header class="av-public-shell">
      <div class="av-public-shell__inner">
        <a class="av-public-shell__brand" href="index.html" aria-label="Adminerva home">
          <img src="assets/adminerva-brand-badge-192.png" width="34" height="34" alt="">
          <span><span class="av-public-shell__wordmark">ADMINERVA</span><small>Learning workspace</small></span>
        </a>
        <nav class="av-public-shell__links" aria-label="Public navigation">${linkMarkup}</nav>
        <div class="av-public-shell__actions">${guestButton}${action}</div>
        <details class="av-public-shell__menu">
          <summary aria-label="Open navigation">☰</summary>
          <nav class="av-public-shell__menu-panel" aria-label="Mobile public navigation">
            ${linkMarkup}
            ${guestControls?'<button id="guest-signout-mobile" type="button" hidden>Sign out</button>':""}
            ${action}
          </nav>
        </details>
      </div>
    </header>`;
  const menu=root.querySelector(".av-public-shell__menu");
  document.addEventListener("click",event=>{if(menu?.open&&!menu.contains(event.target))menu.open=false;});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&menu?.open&&!event.defaultPrevented){menu.open=false;menu.querySelector("summary")?.focus();event.preventDefault();}});
  menu?.addEventListener("click",event=>{if(event.target.closest("a"))menu.open=false;});
  if(guestControls){
    const desktop=root.querySelector("#guest-signout"),mobile=root.querySelector("#guest-signout-mobile");
    if(desktop&&mobile){
      const observer=new MutationObserver(()=>{mobile.hidden=desktop.hidden;});
      mobile.hidden=desktop.hidden;
      observer.observe(desktop,{attributes:true,attributeFilter:["hidden"]});
      mobile.addEventListener("click",()=>desktop.click());
    }
  }
}

// Public URLs stay public by default, including in standalone/native previews.
// Only a same-origin Home resource visit opts into the existing auth guard.
const homeResources=new Set(["downloads.html","opportunities.html","pulse.html","patch-notes.html"]);
const resourcePath=location.pathname.split("/").pop();
if(root&&homeResources.has(resourcePath)&&new URLSearchParams(location.search).get("workspace")==="home"){
  const verifiedNav=document.createElement("div");
  verifiedNav.id="adminerva-nav";verifiedNav.hidden=true;
  verifiedNav.dataset.publicHomeShell="true";verifiedNav.dataset.module="global";
  verifiedNav.dataset.page=root.dataset.page||"";
  root.after(verifiedNav);
  let mounting=false;
  const mountVerifiedShell=async()=>{
    if(mounting||!verifiedNav.dataset.verifiedRole)return;
    mounting=true;
    try{
      // Most public pages deliberately omit Tailwind. Use the same utility
      // stylesheet as authenticated pages, only on verified Home visits.
      if(!document.querySelector('script[src="https://cdn.tailwindcss.com"]')){
        await new Promise((resolve,reject)=>{
          const script=document.createElement("script");
          script.src="https://cdn.tailwindcss.com";
          script.onload=resolve;script.onerror=reject;document.head.append(script);
        });
      }
      await import("./adminerva-nav.js?v=20261212-home-continuity");
    }catch{
      // Never hide the public header if shared navigation cannot load.
      mounting=false;
    }
  };
  document.addEventListener("adminerva:role-ready",mountVerifiedShell);
  // Preserve Home context for links between the same four public resources,
  // but never add school identifiers or forward it to external URLs.
  document.addEventListener("click",event=>{
    if(verifiedNav.hidden)return;
    const link=event.target.closest?.("a[href]");if(!link)return;
    try{
      const target=new URL(link.href,location.href),base=new URL(".",location.href);
      const page=target.pathname.slice(base.pathname.length);
      if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname)||!homeResources.has(page))return;
      target.searchParams.set("workspace","home");link.href=target.href;
    }catch{}
  },true);
  import("./auth-guard-v4-pilot.js?v=20261212-home-continuity").catch(()=>{});
}
