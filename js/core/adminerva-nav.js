/** Shared, role-aware navigation. Page guards remain responsible for access. */
// Lightweight internal diagnostics use the authenticated session only; writes are
// server validated and available to Platform Administrators through audited reads.
import("./platform-account-diagnostics.mjs?v=20261205-privacy-recovery").catch(()=>{});
if(!document.getElementById("adminerva-analytics-script")){
  const analytics=document.createElement("script");
  analytics.id="adminerva-analytics-script";
  analytics.src="js/core/adminerva-analytics.js?v=20261123-pilot-research-1";
  analytics.defer=true;
  document.head.append(analytics);
}
// HTML navigation prefetch is strictly intent-triggered and never reads school data.
if(!document.getElementById("adminerva-navigation-prefetch")){
  const prefetch=document.createElement("script");
  prefetch.id="adminerva-navigation-prefetch";
  prefetch.src="js/core/navigation-prefetch.js?v=4.0.0";
  prefetch.defer=true;
  document.head.append(prefetch);
}
if(!document.getElementById("adminerva-loading-polish")){
  const loaderPolish=document.createElement("script");
  loaderPolish.id="adminerva-loading-polish";
  loaderPolish.src="js/core/loading-polish.js?v=4.0.0";
  loaderPolish.defer=true;
  document.head.append(loaderPolish);
}
const initializeNavigation = () => {
  try{
    document.documentElement.dataset.adminervaDensity=localStorage.getItem("Adminerva_interface_density")||"comfortable";
    document.documentElement.dataset.adminervaReduceMotion=String(localStorage.getItem("Adminerva_reduce_motion")==="1");
  }catch{}
  if(!document.querySelector('link[rel="manifest"]')){
    const manifest=document.createElement("link");manifest.rel="manifest";manifest.href="manifest.webmanifest";document.head.append(manifest);
  }
  if(!document.querySelector('link[rel="apple-touch-icon"]')){
    const icon=document.createElement("link");icon.rel="apple-touch-icon";icon.sizes="180x180";icon.href="assets/adminerva-touch-icon-180.png";document.head.append(icon);
  }
  if(!document.querySelector('link[rel="icon"]')){
    const icon=document.createElement("link");icon.rel="icon";icon.type="image/png";icon.sizes="32x32";icon.href="assets/adminerva-favicon-32.png";document.head.append(icon);
  }
  const removePassiveLegacyNotices = scope => {
    const candidates = [];
    if (scope?.matches?.(".av-scope-notice,.av-teacher-scope-note,[data-av-scope-notice],[role='note']")) candidates.push(scope);
    scope?.querySelectorAll?.(".av-scope-notice,.av-teacher-scope-note,[data-av-scope-notice],[role='note']").forEach(node=>candidates.push(node));
    for (const node of candidates) {
      const text = String(node.textContent||"").replace(/\s+/g," ").trim();
      if (node.matches(".av-scope-notice,.av-teacher-scope-note,[data-av-scope-notice]") ||
          (text.length < 320 && text.startsWith("Assigned-section access is enforced."))) {
        node.remove();
      }
    }
  };
  removePassiveLegacyNotices(document);
  if (document.body && typeof MutationObserver !== "undefined") {
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType === 1) removePassiveLegacyNotices(node);
      }
    }).observe(document.body,{childList:true,subtree:true});
  }

  const root = document.getElementById("adminerva-nav");
  if (!root) return;
  let currentRole, disclosures = [], utilitiesMounted = false, navigationEpoch=0, desktopOverflowObserver=null;
  let lastRenderRole="",advisoryGranted=false,advisoryKey="",advisoryEpoch=0,renderedLocation="";
  // Task/student IDs may change as teachers grade; those do not change the menu.
  const navigationLocation=()=>{
    const query=new URLSearchParams(location.search),keys=["schoolId","workspace","feature","view","kind","offering","offeringId","subjectId","subject","legacy"];
    return JSON.stringify([location.pathname,location.hash||"",...keys.map(key=>query.get(key)||"")]);
  };
  const renderNavigation = async userRole => {
  const turn=++navigationEpoch;
  desktopOverflowObserver?.disconnect();desktopOverflowObserver=null;
  lastRenderRole=userRole;renderedLocation=navigationLocation();
  // Retain mounted account utilities and their listeners during a verified-role
  // refresh. Only links and menus are rebuilt; notifications subscribe once.
  const accountControls = root.querySelector("#av-account-controls");
  const informationPanel = root.querySelector("#av-information-panel");
  const activeModule = root.getAttribute("data-module") || "lesson";
  const activePage = root.getAttribute("data-page") || "planner";
  const isStudent = userRole === "student" || (!userRole && activeModule.startsWith("student"));
  const isSuperAdmin = userRole === "superadmin";
  const isSchoolAdmin = userRole === "schooladmin" || root.dataset.schoolAdmin === "true";
  const isRegistrar = userRole === "registrar" || root.dataset.schoolRegistrar === "true";
  const isPlatformOwner = userRole === "platformowner" || root.dataset.platformAdmin === "true";
  const hasSchoolTeacher = root.dataset.schoolTeacher === "true";
  const hasSchoolStudent = root.dataset.schoolStudent === "true";
  const studentSettingsRoute = hasSchoolStudent ? "school-student-settings.html" : "student-settings.html";
  const v4OnlyTeacher = root.dataset.v4OnlyTeacher === "true";
  const v4OnlyStudent = root.dataset.v4OnlyStudent === "true";
  const platformTestMode = root.dataset.platformTestMode === "true";
  const {buildNavigationIA,contextualGroupLimit,compactPlatformNavigation}=await import("./navigation-ia.mjs?v=20261227-platform-catalog1");
  if(turn!==navigationEpoch)return;
  const ia=buildNavigationIA({
    isStudent,isSuperAdmin,isSchoolAdmin,isRegistrar,isPlatformOwner,
    hasSchoolTeacher,hasSchoolStudent,v4OnlyTeacher,v4OnlyStudent,platformTestMode,hasAdvisory:advisoryGranted,
    verifiedRole:root.dataset.verifiedAccountUid?root.dataset.verifiedRole:"",platformViewSchool:root.dataset.platformViewSchool,platformAssistMode:root.dataset.platformAssistMode==="true",
    verifiedSchoolId:root.dataset.verifiedRole?root.dataset.verifiedSchoolId:"",
  });
  const {currentArea,currentPage,currentRoute,workspaceRoute,homeRoute,homeLabel,roleLabel,
    workspaceSections,activeWorkspaceId,breadcrumbs}=ia;
  const groups=compactPlatformNavigation(ia.groups,activeWorkspaceId,currentRoute);
  currentRole=ia.systemDefault?"platformowner":ia.studentView?"student":ia.schoolAdminView?"schooladmin":
    ia.registrarView?"registrar":"teacher";
  const escapeHTML = value => String(value??"").replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const breadcrumbMarkup=(breadcrumbs?.length?breadcrumbs:[{label:currentArea,route:workspaceRoute||homeRoute}]).map((crumb,index,all)=>{
    const last=index===all.length-1;
    const label=escapeHTML(crumb.label);
    const separator=index?'<span aria-hidden="true" class="av-breadcrumb-separator">›</span>':"";
    return separator+(crumb.route&&!last
      ?'<a class="av-breadcrumb-link" href="'+escapeHTML(crumb.route)+'">'+label+'</a>'
      :'<span class="av-breadcrumb-label"'+(last?' aria-current="page"':'')+'>'+label+'</span>');
  }).join("");
  const workspaceHealth=item=>{
    const metas=item.groups.flatMap(group=>group.items).map(entry=>entry[3]||{});
    const allFuture=metas.length>0&&metas.every(meta=>meta.future||meta.status==="future");
    const allOld=metas.length>0&&metas.filter(meta=>!meta.future).length>0&&
      metas.filter(meta=>!meta.future).every(meta=>meta.old===true);
    const needsWork=metas.some(meta=>meta.status==="needs_work"||meta.old===true)||
      (!allFuture&&metas.some(meta=>meta.future||meta.status==="future"));
    return {
      status:allFuture?"future":needsWork?"needs_work":"stable",
      old:allOld,
      tip:allFuture
        ?"Future development: this workspace is reserved in Adminerva but its operational tools are not implemented yet."
        :needsWork
          ?"Needs further development or enhancement. Some tools are active now while other workflow/UI work remains."
          :"Operational workspace."
    };
  };
  const quietWorkspaces=new Set(["classroom","advisory","preparation","personnel-self-service","staff-other","student-progress","games","laboratory","student-services","student-other"]);
  const quietStatus=quietWorkspaces.has(activeWorkspaceId)||ia.studentView;
  const indicatorMarkup=(status,tip)=>status==="stable"?"":
    `<span class="av-dev-indicator av-dev-indicator--${status==="future"?"future":"needs"}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}"></span>`;
  const oldBadgeMarkup=tip=>`<span class="av-old-badge" title="${escapeHTML(tip||"Older workflow retained for current users.")}">OLD</span>`;
  const workspaceLinkMarkup = item => {
    const active=item.id===activeWorkspaceId,health=workspaceHealth(item);
    return `<article class="av-workspace-card${active?" is-active":""}" data-workspace-card="${escapeHTML(item.id)}">
      <a href="${item.route}" class="av-workspace-card-main"${active?' aria-current="location"':""}>
        <span class="av-workspace-card-heading">
          <span class="av-workspace-card-title">${escapeHTML(item.label)}</span>
          <span class="av-nav-status-cluster">${health.old?oldBadgeMarkup("OLD workspace retained because existing classes or records still use it."):""}${indicatorMarkup((quietWorkspaces.has(item.id)||ia.studentView)&&health.status==="needs_work"?"stable":health.status,health.tip)}</span>
        </span>
        <span class="av-workspace-card-description">${escapeHTML(item.description)}</span>
      </a>
    </article>`;
  };
  const workspaceGridMarkup=(workspaceSections||[]).map(section=>`
    <section class="av-workspace-section" aria-labelledby="av-workspace-section-${escapeHTML(section.id)}">
      <h3 id="av-workspace-section-${escapeHTML(section.id)}" class="av-workspace-section-title">${escapeHTML(section.label)}</h3>
      <div class="av-workspace-section-grid">
        ${section.items.map(workspaceLinkMarkup).join("")}
      </div>
    </section>`).join("");
  const workspaceAccordionMarkup=(workspaceSections||[]).map(section=>{
    const containsActive=section.items.some(item=>item.id===activeWorkspaceId);
    return `<details class="av-workspace-accordion-section"${containsActive?" open":""}>
      <summary>
        <span>${escapeHTML(section.label)}</span>
        <span class="av-workspace-section-count">${section.items.length}</span>
      </summary>
      <div class="av-workspace-accordion-links">
        ${section.items.map(workspaceLinkMarkup).join("")}
      </div>
    </details>`;
  }).join("");

  if(!document.getElementById("av-nav-hierarchy-style")){
    const style=document.createElement("style");style.id="av-nav-hierarchy-style";
    style.textContent=`
      /* Keep identity and account controls at their intrinsic widths.
         Long workspace menus may wrap as whole groups; never split words
         or clip the native disclosure panels in a scrolling container. */
      #adminerva-nav .av-nav-home,
      #adminerva-nav .av-module-label{white-space:nowrap;overflow-wrap:normal;word-break:normal;flex:none}
      @media (min-width:1280px){
        #adminerva-nav .av-nav-top{display:grid!important;grid-template-columns:max-content minmax(0,1fr) max-content;align-items:center;min-height:4.35rem!important}
        #adminerva-nav .av-nav-brand{justify-self:start;min-width:max-content}
        #adminerva-nav .av-center-context{justify-self:stretch;min-width:0;max-width:none}
        #adminerva-nav .av-nav-tools{justify-self:end}
        #adminerva-nav #av-desktop-nav{width:100%;max-width:none;flex-wrap:wrap;overflow:visible!important}
        #adminerva-nav #av-desktop-nav.av-overflow-ready{flex-wrap:nowrap!important}
        #adminerva-nav #av-desktop-nav [hidden]{display:none!important}
        #adminerva-nav .av-overflow-panel{position:absolute;right:0;top:100%;margin-top:.5rem;width:min(20rem,calc(100vw - 2rem));max-height:65dvh;overflow-y:auto;overscroll-behavior:contain;z-index:115;padding:.5rem;background:#0f172a;border:1px solid #64748b;border-radius:.75rem;box-shadow:0 12px 32px #0006}
        #adminerva-nav .av-center-group{flex:none}
        #adminerva-nav .av-center-group>summary{display:flex;align-items:center;gap:.35rem;white-space:nowrap;overflow-wrap:normal;word-break:normal}
      }
      #adminerva-nav .av-workspace-menu{
        width:min(72rem,calc(100vw - 2rem));
        max-height:calc(100dvh - 5.5rem);
      }
      #adminerva-nav .av-workspace-section{padding:.58rem}
      #adminerva-nav .av-planned-label{font-size:.68rem;color:#cbd5e1;font-weight:500;flex:none}
      #adminerva-nav .av-workspace-menu-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,22rem);align-items:center;gap:.6rem 1.25rem}
      #adminerva-nav .av-workspace-menu-intro,#adminerva-nav .av-workspace-search{min-width:0}
      #adminerva-nav .av-workspace-search{width:100%;justify-self:end}
      #adminerva-nav .av-workspace-filter-label{display:block;font-size:.75rem;font-weight:700;margin-bottom:.25rem;color:#cbd5e1}
      #adminerva-nav .av-workspace-search-field{position:relative;min-width:0}
      #adminerva-nav .av-workspace-search-icon{position:absolute;left:.7rem;top:50%;transform:translateY(-50%);width:1.05rem;height:1.05rem;color:#94a3b8;pointer-events:none}
      #adminerva-nav .av-workspace-filter{display:block;box-sizing:border-box;width:100%;min-height:44px;margin:0;padding:.45rem .65rem .45rem 2.25rem;border:1px solid #64748b;border-radius:.55rem;background:#0f172a;color:#f8fafc;font:inherit}
      #adminerva-nav .av-workspace-filter:focus-visible{outline:2px solid #22d3ee;outline-offset:2px}
      #adminerva-nav .av-workspace-filter-status{font-size:.75rem;color:#cbd5e1;margin-top:.25rem}
      #adminerva-nav .av-workspace-filter-status:empty{margin:0}
      @media(max-width:639px){
        #adminerva-nav .av-workspace-menu-head{grid-template-columns:minmax(0,1fr);align-items:start;gap:.6rem}
        #adminerva-nav .av-workspace-search{justify-self:stretch}
      }
      #adminerva-nav [data-workspace-card][hidden],#adminerva-nav .av-workspace-section[hidden],#adminerva-nav .av-workspace-accordion-section[hidden]{display:none!important}
      #adminerva-nav .av-workspace-card{min-height:0;padding:.55rem .65rem}
      #adminerva-nav .av-workspace-card-main{display:flex;min-height:44px;justify-content:center}
      #adminerva-nav .av-workspace-card{padding:0}
      #adminerva-nav .av-workspace-card-main:focus-visible{outline:2px solid #22d3ee;outline-offset:-2px}
      #adminerva-nav .av-nav-task-link{overflow-wrap:anywhere}
      #adminerva-nav .av-module-label{min-height:44px}
      #adminerva-nav .av-workspace-menu{overscroll-behavior:contain}
      @media(max-width:767px){
        #adminerva-nav .av-workspace-card-main{min-height:48px;padding:.6rem .7rem}
        #adminerva-nav .av-workspace-card-description{-webkit-line-clamp:2}
        #adminerva-nav .av-workspace-accordion-section>summary:focus-visible{outline:2px solid #22d3ee;outline-offset:-2px}
        #adminerva-nav #av-mobile-nav>details>summary>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
      }
      #adminerva-nav .av-workspace-card-description{-webkit-line-clamp:1}
      #adminerva-nav .av-workspace-quicklinks{display:none!important}
      #adminerva-nav .av-active-workspace{text-decoration:none}
      #adminerva-nav .av-breadcrumbs{display:flex;align-items:center;justify-content:center;gap:.35rem;max-width:100%;min-width:0;font-size:.72rem;line-height:1.35;padding:.2rem .45rem;color:#cbd5e1}
      #adminerva-nav .av-breadcrumbs>*{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #adminerva-nav .av-breadcrumb-link{color:#67e8f9;font-weight:800}
      #adminerva-nav .av-breadcrumb-link:focus-visible{outline:2px solid #22d3ee;outline-offset:2px}
      #adminerva-nav .av-breadcrumb-separator{flex:none;color:#94a3b8}
      #adminerva-nav .av-breadcrumb-label[aria-current="page"]{color:#f1f5f9;font-weight:700}
      #adminerva-nav .av-mobile-breadcrumbs{justify-content:flex-start;min-height:44px;padding:.45rem .65rem;flex-wrap:wrap}
      #adminerva-nav .av-mobile-breadcrumbs>a{display:inline-flex;align-items:center;min-height:44px}
      #adminerva-nav .av-account-trigger{display:flex;align-items:center;justify-content:center;gap:.25rem;min-height:44px;padding:.35rem .55rem;font-size:.8rem;white-space:nowrap}
      #adminerva-nav .av-account-menu{flex:none;min-width:0}
      #adminerva-nav .av-account-panel{width:min(18rem,calc(100vw - 1rem));max-height:calc(100dvh - 5rem);overflow-y:auto;overscroll-behavior:contain}
      #adminerva-nav #av-account-controls .av-account-panel #userEmailDisplay{display:block!important;width:auto;max-width:none!important;white-space:normal;overflow-wrap:anywhere;overflow:visible;font-size:.875rem}
      #adminerva-nav #av-account-controls .av-account-panel .av-nav-role{display:block!important;white-space:normal;overflow-wrap:anywhere}
      #adminerva-nav .av-account-action{min-height:44px;display:flex;align-items:center;white-space:normal}
      #adminerva-nav .av-account-action:focus-visible{outline:2px solid #22d3ee;outline-offset:-2px}
      @media(max-width:360px){
        #adminerva-nav .av-nav-top{gap:.2rem!important;padding-inline:.35rem!important}
        #adminerva-nav .av-nav-brand{gap:.25rem!important}
        #adminerva-nav .av-module-label{padding-inline:.35rem!important}
        #adminerva-nav .av-nav-tools{gap:.2rem!important}
        #adminerva-nav .av-account-trigger{padding-inline:.35rem;font-size:.75rem}
      }
      /* Use the existing admitted menus as phone sheets outside Home as well.
         Keep the dock Home-only; no fixed shortcuts cover assessment or Studio controls. */
      #adminerva-nav .av-shared-phone-close{display:none}
      @media(max-width:767px) and (min-height:441px){
        #adminerva-nav nav:has(.av-module-switcher[open] .av-shared-phone-close,.av-account-menu[open] .av-shared-phone-close){backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
        #adminerva-nav :is(.av-module-switcher[open] .av-workspace-menu,.av-account-menu[open] .av-account-panel):has(>.av-shared-phone-close){
          box-sizing:border-box;position:fixed!important;inset:auto 0 0!important;width:100%!important;max-width:none!important;
          max-height:min(78vh,36rem);max-height:min(78dvh,36rem);margin:0!important;
          padding:.7rem max(.75rem,env(safe-area-inset-right,0px)) max(.85rem,env(safe-area-inset-bottom,0px)) max(.75rem,env(safe-area-inset-left,0px));
          border-radius:22px 22px 0 0;overscroll-behavior:contain;overflow:auto;box-shadow:0 -12px 36px #0005;scroll-padding-top:3.5rem;
        }
        #adminerva-nav .av-shared-phone-close{display:block;position:sticky;top:0;margin:0 0 .35rem auto;min-height:44px;min-width:64px;border:1px solid #64748b;border-radius:12px;padding:.4rem .75rem;background:#17283c;color:#fff;font-weight:700;z-index:2}
        #adminerva-nav .av-shared-phone-close:focus-visible{outline:2px solid #67e8f9;outline-offset:2px}
        #adminerva-nav .av-workspace-menu:has(>.av-shared-phone-close) .av-workspace-filter{min-height:48px;font-size:16px}
        #adminerva-nav:has(.av-account-menu[open] .av-shared-phone-close) .av-phone-dock{visibility:hidden;pointer-events:none}
      }
      #adminerva-nav details[open]>.av-nav-chevron{transform:rotate(180deg)}
      #adminerva-nav .av-nav-chevron{transition:transform .12s ease}
      @media(min-width:1500px){
        #adminerva-nav .av-workspace-menu{width:min(76rem,calc(100vw - 2rem))}
      }
      @media(min-width:768px) and (max-width:1499px){
        #adminerva-nav .av-workspace-section-grid{grid-template-columns:1fr!important}
      }
      @media(max-width:1279px){
        #adminerva-nav #av-mobile-nav>details>summary{display:grid!important;grid-template-columns:minmax(0,1fr) auto;gap:.75rem}
      }
    `;document.head.append(style);
  }
  root.innerHTML = `
    <nav aria-label="Adminerva main navigation" class="bg-gray-900/95 backdrop-blur-md text-white shadow-lg relative z-50 border-b border-cyan-900/50 sticky top-0">
      <div class="max-w-screen-2xl mx-auto">
        <div class="av-nav-top flex justify-between items-center min-h-14 px-4 sm:px-6 lg:px-8">
          <div class="av-nav-brand flex items-center gap-3 min-w-0">
            <a href="${homeRoute}" class="av-nav-home flex items-center gap-2 min-h-10 rounded-lg" aria-label="Adminerva · ${homeLabel}"${activeWorkspaceId === "home" && currentPage === "Overview" ? ' aria-current="page"' : ""}>
              <span class="av-brand-mark"><img src="assets/adminerva-brand-badge-192.png" alt="" width="32" height="32" class="h-8 w-8 object-contain"></span>
              <span class="av-nav-wordmark hidden sm:inline font-extrabold tracking-wide">ADMINERVA</span>
              <span class="sr-only">${escapeHTML(homeLabel)}</span>
            </a>
            <details class="av-module-switcher relative group">
              <summary class="av-module-label flex items-center gap-2 list-none cursor-pointer rounded-lg px-3 py-2 min-h-10 text-sm font-bold text-cyan-100 border border-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400" aria-label="Switch workspace">
                <span>Workspaces</span><span aria-hidden="true">▾</span>
              </summary>
              <div class="av-nav-menu-panel av-workspace-menu absolute left-0 top-full mt-2 z-[110] rounded-xl bg-slate-900 border border-slate-600 shadow-2xl">
                <div class="av-workspace-menu-head">
                  <div class="av-workspace-menu-intro">
                    <p class="av-workspace-menu-eyebrow">Workspaces</p>
                    <p class="av-workspace-menu-caption">Choose a major Adminerva area.</p>
                    <p class="av-workspace-menu-caption">Tools marked Planned are not yet operational.</p>
                  </div>
                  <div class="av-workspace-search">
                    <label class="av-workspace-filter-label" for="av-workspace-filter">Find a workspace</label>
                    <div class="av-workspace-search-field">
                      <svg class="av-workspace-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"></circle><path d="m16 16 5 5"></path></svg>
                      <input id="av-workspace-filter" class="av-workspace-filter" type="search" placeholder="Search workspaces…" autocomplete="off">
                    </div>
                    <p class="av-workspace-filter-status" role="status" aria-live="polite"></p>
                  </div>
                </div>
                <div class="av-workspace-grid-view">
                  ${workspaceGridMarkup}
                </div>
                <div class="av-workspace-accordion-view">
                  ${workspaceAccordionMarkup}
                </div>
              </div>
            </details>
          </div>
          <div class="av-center-context hidden xl:flex flex-col items-center justify-center min-w-0 self-stretch py-1">
            <div role="navigation" aria-label="Current workspace location" class="av-breadcrumbs av-active-workspace">${breadcrumbMarkup}</div>
            <div id="av-desktop-nav" class="flex gap-1 items-center justify-center min-w-0"></div>
          </div>
          <div id="av-account-controls" class="av-nav-tools flex items-center gap-2">
            <button type="button" title="Report Issue" aria-label="Help and updates" class="min-h-10 min-w-10 rounded-lg border border-slate-600 text-base font-bold hover:bg-slate-800" onclick="const m=document.getElementById('bug-modal');if(m){m.hidden=false;m.classList.remove('hidden')}">?</button>
            <a href="${isStudent ? studentSettingsRoute : "settings.html"}" title="Account settings" aria-label="Account settings" class="min-h-10 min-w-10 flex items-center justify-center rounded-lg border border-slate-600 hover:bg-slate-800"><img class="av-nav-control-icon" src="assets/ui/settings.svg" width="20" height="20" alt="" aria-hidden="true"></a>
            <details class="av-account-menu relative">
              <summary class="av-account-trigger list-none cursor-pointer rounded-lg border border-slate-600 text-cyan-100 font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400" aria-label="Account menu">
                <span>Account</span><span aria-hidden="true">▾</span>
              </summary>
              <div class="av-nav-menu-panel av-account-panel absolute right-0 top-full mt-2 z-[120] rounded-xl bg-slate-900 border border-slate-600 shadow-2xl p-2 text-left">
                <div class="av-account-identity px-3 py-2 border-b border-slate-700 mb-2">
                  <span class="block text-xs text-slate-400">Signed in as</span>
                  <span id="userEmailDisplay" class="block text-sm font-semibold text-slate-100"></span>
                  <span class="av-nav-role block text-xs text-cyan-300">${escapeHTML(roleLabel)}</span>
                </div>
                <a href="login.html?switch=1" data-native-account-switch class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Switch account</a>
                <a data-account-settings href="${isStudent ? studentSettingsRoute : "settings.html"}" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Settings</a>
                <a href="downloads.html?workspace=home" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Apps &amp; Downloads</a>
                <a href="issues.html" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">My reports & support</a>
                <a href="wiki.html#privacy" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Privacy</a>
                <button type="button" id="signOutBtn" class="av-account-action w-full text-left rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800 border-t border-slate-700">Sign out</button>
              </div>
            </details>
          </div>
        </div>
        <div id="av-mobile-nav" class="xl:hidden border-t border-slate-700"></div>
        <div id="av-announcement-ticker" hidden></div>
      </div>
    </nav>`;
  if(root.dataset.publicHomeShell==="true"&&root.dataset.verifiedRole){
    root.hidden=false;
    document.getElementById("adminerva-public-nav")?.setAttribute("hidden","");
  }
  if (accountControls) {
    root.querySelector("#av-account-controls").replaceWith(accountControls);
    const roleDisplay = accountControls.querySelector(".av-nav-role");
    if (roleDisplay) roleDisplay.textContent = roleLabel;
    const settings = accountControls.querySelector('a[title="Account settings"]');
    if (settings) settings.href = isStudent ? studentSettingsRoute : "settings.html";
    const accountSettings=accountControls.querySelector("[data-account-settings]");
    if(accountSettings)accountSettings.href=isStudent?studentSettingsRoute:"settings.html";
  }
  if (informationPanel) root.append(informationPanel);
  const emailDisplay = root.querySelector("#userEmailDisplay");
  if (emailDisplay && root.dataset.accountEmail) emailDisplay.textContent = root.dataset.accountEmail;
  const informationSettings = root.querySelector("[data-information-settings]");
  if (informationSettings) informationSettings.href = isStudent ? studentSettingsRoute : "settings.html";

  const appendStatus=(row,meta)=>{
    const cluster=document.createElement("span");cluster.className="av-nav-status-cluster";
    if(meta.old){
      const badge=document.createElement("span");badge.className="av-old-badge";badge.textContent="OLD";
      badge.title="Older Adminerva workflow retained because it is still in use.";
      cluster.append(badge);
    }
    const status=meta.future||meta.status==="future"?"future":
      meta.status==="needs_work"||meta.old?"needs_work":"stable";
    if(status==="future"||(!quietStatus&&status==="needs_work")){
      const dot=document.createElement("span");
      dot.className="av-dev-indicator av-dev-indicator--"+(status==="future"?"future":"needs");
      dot.title=meta.tip||(status==="future"?"Future development":"Needs further development or enhancement");
      dot.setAttribute("aria-label",dot.title);
      cluster.append(dot);
    }
    if(cluster.childNodes.length)row.append(cluster);
  };
  const makeLink = (item, mobile) => {
    const meta=item[3]||{};
    if(!item[2]||(meta.future&&!meta.plannedPage)){
      const disabled=document.createElement("span");
      disabled.className="av-nav-future block rounded-lg px-3 py-2.5 text-sm text-slate-500 cursor-not-allowed"+
        (mobile?" min-h-11 flex items-center":"");
      disabled.setAttribute("aria-disabled","true");
      const row=document.createElement("span");row.className="flex items-center justify-between gap-2 w-full";
      const label=document.createElement("span");label.textContent=item[1];row.append(label);
      appendStatus(row,{...meta,future:true,status:"future"});
      disabled.append(row);return disabled;
    }
    const link=document.createElement("a");
    link.href=item[2];
    if(meta.tip)link.title=meta.tip;
    link.className="av-nav-task-link block rounded-lg px-3 py-2.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 "+
      (item[2]===currentRoute?"bg-cyan-900/50 text-cyan-100 border-l-2 border-cyan-400":"text-slate-200 hover:bg-slate-700 hover:text-white")+
      (mobile?" min-h-11":"");
    const row=document.createElement("span");row.className="flex items-center justify-between gap-2 w-full";
    const label=document.createElement("span");label.textContent=item[1];row.append(label);
    if(meta.plannedPage){const badge=document.createElement("span");badge.className="av-planned-label";badge.textContent="Planned";row.append(badge);}else appendStatus(row,meta);
    link.append(row);
    if(item[2]===currentRoute)link.setAttribute("aria-current","page");
    return link;
  };
  const isActiveGroup = group => group.items.some(item => item[2]&&item[2]===currentRoute);
  const makeGroup = (group, mobile) => {
    const details=document.createElement("details");
    details.dataset.navGroup=mobile?"mobile":"desktop";
    details.className=mobile?"rounded-lg border border-slate-700/80":"relative av-center-group";
    const summary=document.createElement("summary");
    summary.className="list-none cursor-pointer select-none font-bold rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 "+
      (mobile?"text-slate-100 text-sm px-3 py-3 min-h-11":"text-sm px-3 py-1.5 min-h-8 "+
      (isActiveGroup(group)?"text-cyan-300 bg-slate-800":"text-slate-200 hover:text-cyan-300 hover:bg-slate-800"));
    const groupMetas=group.items.map(item=>item[3]||{});
    const groupAllFuture=groupMetas.length>0&&groupMetas.every(meta=>meta.future||meta.status==="future");
    const groupNeeds=groupMetas.some(meta=>meta.status==="needs_work"||meta.old)||
      (!groupAllFuture&&groupMetas.some(meta=>meta.future||meta.status==="future"));
    const summaryLabel=document.createElement("span");summaryLabel.textContent=group.name+" ▾";summary.append(summaryLabel);
    if(groupAllFuture||(!quietStatus&&groupNeeds)){
      const dot=document.createElement("span");
      dot.className="av-dev-indicator av-dev-indicator--"+(groupAllFuture?"future":"needs");
      dot.title=groupAllFuture?"Future development":"Contains tools that need further development or enhancement.";
      dot.setAttribute("aria-label",dot.title);summary.append(dot);
    }
    summary.setAttribute("aria-label",group.name+" pages");
    details.append(summary);
    const panel=document.createElement("div");
    panel.className=mobile?"p-2 space-y-1":"av-nav-menu-panel absolute left-1/2 -translate-x-1/2 top-full mt-2 w-64 z-[110] bg-slate-900 border border-slate-600 shadow-2xl rounded-xl p-2 max-h-[70dvh] overflow-y-auto";
    for(const item of group.items)panel.append(makeLink(item,mobile));
    details.append(panel);
    if(mobile&&isActiveGroup(group))details.open=true;
    return details;
  };
  const desktop=root.querySelector("#av-desktop-nav"),mobile=root.querySelector("#av-mobile-nav");
  if(desktop)desktop.replaceChildren(...groups.map(group=>makeGroup(group,false)));
  // Measure the actual available center width instead of guessing from the
  // viewport. Keep mobile navigation unchanged and never clip group menus.
  if(desktop&&groups.length>1&&typeof ResizeObserver!=="undefined"){
    const originals=[...desktop.children];
    const more=document.createElement("details");more.className="relative av-center-group av-overflow-menu";more.hidden=true;
    const summary=document.createElement("summary");summary.className="list-none cursor-pointer font-bold rounded-lg text-sm px-3 py-1.5 min-h-8 text-slate-200 hover:text-cyan-300 hover:bg-slate-800";summary.textContent="More ▾";summary.setAttribute("aria-label","More workspace pages");
    const panel=document.createElement("div");panel.className="av-overflow-panel";
    const extras=groups.map(group=>{const entry=makeGroup(group,true);entry.open=false;entry.hidden=true;panel.append(entry);return entry;});
    more.append(summary,panel);desktop.append(more);desktop.classList.add("av-overflow-ready");
    let cutoff=groups.length;
    const fit=()=>{
      const available=desktop.clientWidth;if(!available)return;
      for(const original of originals)original.hidden=false;
      more.hidden=false;
      const gap=parseFloat(window.getComputedStyle(desktop).columnGap)||4;
      const widths=originals.map(original=>original.getBoundingClientRect().width);
      const next=contextualGroupLimit(widths,available,more.getBoundingClientRect().width,gap);
      for(let index=0;index<originals.length;index++){
        const overflow=index>=next;
        if(overflow&&originals[index].contains(document.activeElement))summary.focus();
        originals[index].hidden=overflow;extras[index].hidden=!overflow;
        if(overflow)originals[index].open=false;else extras[index].open=false;
      }
      more.hidden=next===widths.length;
      if(more.hidden){if(more.contains(document.activeElement))originals[Math.min(cutoff,widths.length-1)]?.querySelector("summary")?.focus();more.open=false;}
      const activeOverflow=groups.slice(next).some(isActiveGroup);
      summary.classList.toggle("text-cyan-300",activeOverflow);summary.setAttribute("aria-label",activeOverflow?"More workspace pages, contains current page":"More workspace pages");
      cutoff=next;
    };
    desktopOverflowObserver=new ResizeObserver(fit);desktopOverflowObserver.observe(desktop);fit();
  }
  if(mobile){
    mobile.replaceChildren();mobile.hidden=!groups.length;
    if(groups.length){
      const details=document.createElement("details");details.id="av-mobile-staff-menu";
      const summary=document.createElement("summary");
      summary.className="flex items-center justify-between px-4 sm:px-6 py-3 font-bold text-sm text-cyan-100 min-h-11 cursor-pointer";
      summary.innerHTML="<span class=\"truncate\">"+escapeHTML(currentArea)+"</span><span class=\"text-slate-400 font-semibold truncate\">"+escapeHTML(currentPage)+" ▾</span>";details.append(summary);
      const panel=document.createElement("div");
      panel.className="av-nav-mobile-panel bg-slate-900 border-t border-slate-700 px-3 py-3 max-h-[65dvh] overflow-y-auto overscroll-contain space-y-2";
      const trail=document.createElement("div");trail.className="av-breadcrumbs av-mobile-breadcrumbs";trail.setAttribute("role","navigation");trail.setAttribute("aria-label","Current workspace location");trail.innerHTML=breadcrumbMarkup;panel.append(trail,...groups.map(group=>makeGroup(group,true)));
      details.append(panel);mobile.append(details);
    }else mobile.hidden=true;
  }

  // Shared phone Home dock: forward to the existing role-aware controls.
  // No parallel workspace catalog, notification listener or authorization path.
  const phoneHome=document.querySelector('main[data-home-stable]:is([data-home-experience="student"],[data-home-experience="teacher"],[data-home-experience="admin"])');
  if(phoneHome&&root.dataset.verifiedRole&&root.dataset.verifiedAccountUid){
    const dock=document.createElement("nav");dock.className="av-phone-dock";dock.setAttribute("aria-label","Mobile Home shortcuts");
    const icon=paths=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+paths+'</svg>';
    const item=(label,shape,action,center=false)=>{
      const button=document.createElement("button");button.type="button";button.className=center?"av-phone-dock-center":"";
      button.innerHTML=icon(shape)+'<span>'+label+'</span>';
      button.addEventListener("click",event=>{event.stopPropagation();action();});dock.append(button);return button;
    };
    const reveal=selector=>{
      const trigger=root.querySelector(selector);if(!trigger)return;
      root.scrollIntoView({block:"start",behavior:"instant"});
      trigger.click();trigger.focus({preventScroll:true});
    };
    const home=item("Home",'<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/>',()=>{root.scrollIntoView({block:"start",behavior:"instant"});});
    if(activeWorkspaceId==="home")home.setAttribute("aria-current","page");
    item("Tools",'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',()=>{
      const target=phoneHome.querySelector("#areasHeading,#teacherWorkflowHeading,#adminWorkflowHeading");
      if(target){target.setAttribute("tabindex","-1");target.focus({preventScroll:true});target.scrollIntoView({block:"start",behavior:"instant"});}
    });
    const workspaceButton=item("Workspaces",'<path d="M4 8h16M16 4l4 4-4 4M20 16H4m4-4-4 4 4 4"/>',()=>reveal(".av-module-switcher>summary"),true);
    const switcher=root.querySelector(".av-module-switcher"),panel=switcher?.querySelector(".av-workspace-menu");
    if(panel){
      const summary=switcher.querySelector("summary");
      const close=document.createElement("button");
      close.type="button";close.className="av-phone-workspace-close";close.textContent="Close";
      close.setAttribute("aria-label","Close workspace selector");
      panel.prepend(close);
      panel.id="av-phone-workspace-panel";
      workspaceButton.setAttribute("aria-controls",panel.id);
      const sync=()=>workspaceButton.setAttribute("aria-expanded",String(switcher.open));
      switcher.addEventListener("toggle",sync);sync();
      workspaceButton.addEventListener("click",()=>{
        if(switcher.open&&close.getClientRects().length)close.focus({preventScroll:true});
      });
      close.addEventListener("click",event=>{
        event.stopPropagation();
        // The canonical summary stays visible when the dock is hidden.
        // Move focus out of the closing subtree before hiding it.
        summary?.focus({preventScroll:true});
        switcher.open=false;
      });
    }
    item("Alerts",'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',()=>reveal("#av-alert-toggle"));
    item("Account",'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',()=>reveal(".av-account-menu>summary"));
    root.append(dock);
  }

  // Account controls can survive a navigation rerender; do not duplicate their
  // close action. Remove the presentation affordance if admission was lost.
  const admittedPhoneNavigation=Boolean(root.dataset.verifiedRole&&root.dataset.verifiedAccountUid);
  function mountSharedPhoneSheet(selector,panelSelector,label,enabled){
    const details=root.querySelector(selector),panel=details?.querySelector(panelSelector);
    if(!panel)return;
    const existing=panel.querySelector(":scope > .av-shared-phone-close");
    if(!enabled){existing?.remove();return;}
    if(existing)return;
    const close=document.createElement("button");
    close.type="button";close.className="av-shared-phone-close";close.textContent="Close";
    close.setAttribute("aria-label",label);
    panel.prepend(close);
    close.addEventListener("click",event=>{
      event.stopPropagation();
      details.querySelector("summary")?.focus({preventScroll:true});
      details.open=false;
    });
  }
  mountSharedPhoneSheet(".av-module-switcher",".av-workspace-menu","Close workspace selector",admittedPhoneNavigation&&!phoneHome);
  mountSharedPhoneSheet(".av-account-menu",".av-account-panel","Close account menu",admittedPhoneNavigation);

  const workspaceFilter=root.querySelector("#av-workspace-filter");
  if(workspaceFilter){
    const status=root.querySelector(".av-workspace-filter-status");
    const cards=[...root.querySelectorAll("[data-workspace-card]")];
    const sections=[...root.querySelectorAll(".av-workspace-section,.av-workspace-accordion-section")];
    const originallyOpen=new Map(sections.filter(s=>s.tagName==="DETAILS").map(s=>[s,s.open]));
    workspaceFilter.addEventListener("input",()=>{
      const terms=workspaceFilter.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const matches=new Set();
      for(const card of cards){card.hidden=!terms.every(term=>card.textContent.toLowerCase().includes(term));if(!card.hidden)matches.add(card.dataset.workspaceCard);}
      for(const section of sections){section.hidden=![...section.querySelectorAll("[data-workspace-card]")].some(card=>!card.hidden);if(originallyOpen.has(section))section.open=terms.length?!section.hidden:originallyOpen.get(section);}
      if(status)status.textContent=terms.length?(matches.size?`${matches.size} matching workspaces`:"No matching workspaces. Clear search to see all."):"";
    });
  }

  // Native disclosures support touch and keyboard. Peer menus close each other;
  // nested mobile groups keep the parent menu open.
  disclosures = [...root.querySelectorAll("details")];
  for (const details of disclosures) details.addEventListener("toggle", () => {
    if (!details.open || details.hidden || details.closest?.("[hidden]")) return;
    for (const other of disclosures) if (other !== details && !other.contains(details) && !details.contains(other)) {
      if(workspaceFilter?.value?.trim()&&details.classList?.contains("av-workspace-accordion-section")&&other.classList?.contains("av-workspace-accordion-section"))continue;
      other.open = false;
    }
  });
  // Reserved pages use the exact same admitted navigation model. Never render
  // arbitrary URL labels or call operational services from the informational page.
  const plannedHost=document.getElementById("fw-content");
  if(plannedHost&&(!root.dataset.verifiedRole||!root.dataset.verifiedAccountUid)){
    plannedHost.replaceChildren();
    const title=document.getElementById("fw-title"),description=document.getElementById("fw-description");
    if(title)title.textContent="Checking workspace access…";
    if(description)description.textContent="Sign in with an authorized account to view planned tools.";
  }
  if(plannedHost&&root.dataset.verifiedRole&&root.dataset.verifiedAccountUid){
    const title=document.getElementById("fw-title"),description=document.getElementById("fw-description");
    const workspace=ia.plannedWorkspace,feature=ia.plannedFeature;
    if(title)title.textContent=feature?.[1]||workspace?.label||"Destination unavailable";
    if(description)description.textContent=feature?.[3]?.tip&&feature[3].tip!=="Future development"?feature[3].tip:workspace?.description||"This destination is not available in your current role.";
    document.title=(feature?.[1]||workspace?.label||"Planned workspace")+" · Adminerva";
    plannedHost.replaceChildren();
    if(workspace){
      if(feature){
        const section=document.createElement("section");section.className="fw-panel";
        const h=document.createElement("h2");h.textContent="Anticipated workflow";section.append(h);
        const p=document.createElement("p");p.textContent="Illustrative controls only. No records are loaded or saved.";section.append(p);
        const actions=document.createElement("div");actions.className="fw-actions";
        for(const label of (feature[3].actions?.length?feature[3].actions:["Open overview","Review details"])){const button=document.createElement("button");button.type="button";button.disabled=true;button.textContent=label;actions.append(button);}
        section.append(actions);plannedHost.append(section);
      }
      for(const group of workspace.groups){
        const section=document.createElement("section");section.className="fw-panel";
        const heading=document.createElement("h2");heading.textContent=group.name;section.append(heading);
        const grid=document.createElement("div");grid.className="fw-grid";
        for(const item of group.items){
          const meta=item[3]||{},available=Boolean(item[2])&&(!meta.future||meta.plannedPage);
          const card=document.createElement(available?"a":"div");card.className="fw-card";
          if(available)card.href=item[2];else card.setAttribute("aria-disabled","true");
          if(item===feature)card.setAttribute("aria-current","page");
          const name=document.createElement("strong");name.textContent=item[1];
          const state=document.createElement("small");state.textContent=meta.future?(meta.plannedPage?"Planned · not operational":"Planned · unavailable"):"Existing page";
          card.append(name,state);grid.append(card);
        }
        section.append(grid);plannedHost.append(section);
      }
    }else{const p=document.createElement("p");p.textContent="Use the workspace launcher to select an available workspace.";plannedHost.append(p);}
  }
  import("./announcement-ticker.mjs?v=20261208-comms7").then(module=>module.mountAnnouncementTicker(root)).catch(()=>{});
  if (utilitiesMounted) return;
  utilitiesMounted = true;
  // Utility peers coordinate in the shell even when Help is unavailable.
  root.addEventListener("toggle",event=>{if(event.target.tagName==="DETAILS"&&event.target.open)document.dispatchEvent(new CustomEvent("adminerva-menu-open",{detail:"navigation"}));},true);
  document.addEventListener("adminerva-menu-open",event=>{if(event.detail!=="navigation")root.querySelectorAll("details[open]").forEach(details=>details.open=false);});
  const reportButton = root.querySelector('button[title="Report Issue"]');
  if (reportButton) import("./information-menu.mjs?v=7dfbc28f3739")
    .then(module => {
      module.mountInformationMenu(reportButton, root);
      // The shared support page has data-module="global" for both roles.
      // Its account shortcut must still lead students to student settings.
      const settingsLink = root.querySelector("[data-information-settings]");
      if (settingsLink) settingsLink.href = currentRole === "student"
        ? (root.dataset.schoolStudent==="true"?"school-student-settings.html":"student-settings.html")
        : "settings.html";
    })
    .catch(() => {
      reportButton.title = "Report Issue";
      reportButton.setAttribute("aria-label", "Report a problem");
    });
  if (reportButton && !document.getElementById("adminerva-notifications")) {
    const mountPoint = document.createElement("div");
    mountPoint.id = "adminerva-notifications";
    reportButton.parentNode.insertBefore(mountPoint, reportButton);
    import("./notifications.mjs?v=7dfbc28f3739").then(module => module.mountNotificationCenter())
      .catch(error => console.warn("Notification center unavailable:", error));
  }
  import("./account-context-switcher.mjs?v=7dfbc28f3739")
    .then(module=>module.mountAccountContextSwitcher(root))
    .catch(error=>console.warn("Account context switcher unavailable:",error));
  };

  let initialRole = root.dataset.verifiedRole;
  if (!initialRole) try { initialRole = localStorage.getItem("Adminerva_Role"); } catch { /* Presentation only; guards verify access. */ }
  const refreshAdvisory=async()=>{
    const uid=root.dataset.verifiedAccountUid||"",schoolId=root.dataset.verifiedAdvisorySchool||"",role=root.dataset.verifiedRole||"";
    const key=uid&&schoolId&&["teacher","schooladmin","registrar"].includes(role)?uid+"|"+schoolId:"";
    if(key===advisoryKey)return;
    advisoryKey=key;const turn=++advisoryEpoch;
    if(advisoryGranted){advisoryGranted=false;void renderNavigation(lastRenderRole);}
    if(!key)return;
    try{
      const [{app,auth},{getFunctions,httpsCallable}]=await Promise.all([import("./firebase-core.js?v=1.3.0"),import("https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js")]);
      if(turn!==advisoryEpoch||auth.currentUser?.uid!==uid)return;
      const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
      const {data}=await api({schoolId,action:"my_advisory_navigation"});
      if(turn!==advisoryEpoch||auth.currentUser?.uid!==uid||root.dataset.verifiedAdvisorySchool!==schoolId)return;
      if(data?.schoolId===schoolId&&data.hasAdvisory===true){advisoryGranted=true;void renderNavigation(lastRenderRole);}
    }catch{if(turn===advisoryEpoch)advisoryKey=""; /* Retry on reconnect; direct pages retain independent checks. */ }
  };
  const syncRoute=()=>{if(renderedLocation!==navigationLocation())void renderNavigation(lastRenderRole);};
  window.addEventListener("hashchange",syncRoute);
  window.addEventListener("popstate",syncRoute);
  // Navigation API catches same-document replaceState calls (including Gradebook)
  // without intercepting History or modifying the active review controller.
  window.navigation?.addEventListener("currententrychange",syncRoute);
  document.addEventListener("adminerva:navigation-context-changed",syncRoute);
  window.addEventListener("focus",syncRoute);
  window.addEventListener("online",()=>void refreshAdvisory());
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)syncRoute();});
  document.addEventListener("adminerva:school-ready",event=>{
    let eligible=[];try{eligible=JSON.parse(root.dataset.verifiedAdvisorySchools||"[]");}catch{}
    const school=event.detail?.schoolId;
    root.dataset.verifiedAdvisorySchool=eligible.includes(school)?school:"";
    void refreshAdvisory();
  });
  document.addEventListener("adminerva:context-changed",()=>{root.dataset.verifiedAdvisorySchool="";void refreshAdvisory();});
  renderNavigation(initialRole);
  void refreshAdvisory();
  // The guard emits this only after verified admission and page routing checks.
  // This event changes presentation; it does not authorize any data operation.
  document.addEventListener("adminerva:role-ready", event => {
    const role = event.detail?.role;
    if (!["student", "teacher", "registrar", "superadmin", "schooladmin", "platformowner"].includes(role)) return;
    // V4 school/platform flags are written to the nav dataset by the verified
    // auth guard immediately before this event. Always rebuild once so newly
    // granted pilot controls are visible without requiring a reload.
    renderNavigation(role);
    void refreshAdvisory();
  });
  // Carry Home context from existing dashboard/editorial links too. Never
  // rewrite external links or attach school identifiers to public URLs.
  const markHomeResource=event=>{
    if(!root.dataset.verifiedRole)return;
    const link=event.target.closest?.("a[href]");if(!link)return;
    try{
      const base=new URL(".",location.href),target=new URL(link.href,base);
      const page=target.pathname.slice(base.pathname.length);
      if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname)||!["downloads.html","opportunities.html","pulse.html","patch-notes.html"].includes(page))return;
      target.searchParams.set("workspace","home");link.href=target.href;
    }catch{}
  };
  document.addEventListener("pointerdown",markHomeResource,true);
  document.addEventListener("click",markHomeResource,true);
  document.addEventListener("click", event => {
    for (const details of disclosures) if (details.open && !details.contains(event.target)) details.open = false;
  });
  const visibleOverlay = element => {
    if (!element || element.hidden || element.classList.contains("hidden")) return false;
    if (element.matches?.('#manualReviewModal[data-inline-review="true"]')) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  };
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const overlays = [...document.querySelectorAll(
      'dialog[open], [role="dialog"], [aria-modal="true"], [id$="Modal"], [id$="-modal"]'
    )].filter(visibleOverlay);
    const overlay = overlays.at(-1);
    if (overlay) {
      // Let native dialog cancel events enforce in-flight save/review safeguards.
      if (overlay.matches("dialog[open]")) return;
      else {
        const preferred = overlay.querySelector(
          'button[data-close],button[data-dismiss],button[aria-label*="close" i],button[id*="close" i],button[id*="cancel" i],[data-modal-close]'
        );
        const textual = [...overlay.querySelectorAll("button")].find(button =>
          ["×","✕","close","cancel","dismiss"].includes(button.textContent.trim().toLowerCase())
        );
        const control = preferred || textual;
        if (control&&!control.disabled) control.click();
        // Custom dialogs without an explicit close control own their lifecycle.
      }
      event.preventDefault();
      return;
    }
    const details = [...disclosures].reverse().find(item => item.open);
    if (!details) return;
    details.open = false;
    details.querySelector("summary")?.focus();
    event.preventDefault();
  }, true);
  import("./site-updates.mjs?v=1.3.0").then(module => module.mountSiteUpdates())
    .catch(error => console.warn("Site update checks unavailable:", error));
  import("./push-notifications.mjs?v=20261201-native-push-guard").then(module => module.startPushSync())
    .catch(error => console.warn("Device notification sync unavailable:", error));

  root.addEventListener("click", async event => {
    if (event.defaultPrevented) return;
    const bridge=window.adminervaClient;
    const nativeSwitch=Boolean(event.target.closest("a[data-native-account-switch]")&&
      ["desktop","android","ios"].includes(bridge?.kind)&&bridge.protocol===1&&typeof bridge.reportSignedOut==="function");
    const button = event.target.closest("#signOutBtn") || (nativeSwitch?root.querySelector("#signOutBtn"):null);
    if (!button && !nativeSwitch) return;
    event.preventDefault();
    // Switching native accounts must use the same save-aware sign-out path.
    // If the menu is stale or the action is already pending, do not navigate.
    if(!button||button.disabled){event.stopPropagation();return;}
    // Avoid a second signOut() from the document-level legacy auth guard.
    event.stopPropagation();
    // Studio can synchronously cancel sign-out until its exact project
    // snapshot has a confirmed cloud revision; retry after cloud confirmation.
    if(!window.dispatchEvent(new CustomEvent("adminerva:before-signout",{cancelable:true}))){
      button.textContent="Cloud save pending · retry sign out";
      button.title="Keep this workspace open until Studio confirms the cloud save.";
      button.disabled=false;
      return;
    }
    button.textContent = nativeSwitch?"Switching account…":"Signing out…"; button.disabled = true;
    try {
      const [{ getAuth, signOut }] = await Promise.all([
        import("https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js"),
        import("./connection-cache.mjs?v=1.3.0").then(module => module.clearConnectionPreferences())
      ]);
      try{const push=await import("./push-notifications.mjs?v=20261201-native-push-guard");await push.departPushAccount();}catch{}
      const directDesktopSwitch=nativeSwitch&&bridge?.kind==="desktop"&&typeof bridge.getSessionAccount==="function";
      if(directDesktopSwitch){
        const {switchDesktopAccount}=await import("./native-session-admission.mjs");
        await switchDesktopAccount(getAuth(),signOut);
      }else await signOut(getAuth());
      try { for (const key of ["Adminerva_Role", "Adminerva_Mock_Role", "Adminerva_Impersonate"]) localStorage.removeItem(key); } catch { /* Account is already signed out. */ }
      if(directDesktopSwitch)return; // native owner opens the next authorization after teardown
      const desktopBridge=window.adminervaClient;
      if(desktopBridge?.kind==="desktop"&&typeof desktopBridge.reportSignedOut==="function"){
        try{await desktopBridge.reportSignedOut();}catch{}
        // Electron clears private navigation; never leave this learner's
        // account visible or open an external login page after sign-out.
        window.location.replace("guest-home.html");
      }else if(["android","ios"].includes(desktopBridge?.kind)&&desktopBridge.protocol===1&&typeof desktopBridge.reportSignedOut==="function"){
        // Host must close the UID-specific view without deleting local drafts.
        // A failed native close must not open another account in this store.
        await desktopBridge.reportSignedOut();
      }else window.location.href = "login.html";
    } catch (error) {
      console.warn("Sign out failed; preserving the current school session.", error);
      button.textContent="Retry sign out";
      button.title="Sign-out did not complete. Retry before leaving this computer.";
      button.disabled=false;
    }
  });
};
if(document.readyState==="complete"||document.readyState==="interactive")initializeNavigation();
else document.addEventListener("DOMContentLoaded",initializeNavigation);
