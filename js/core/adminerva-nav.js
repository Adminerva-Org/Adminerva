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
document.addEventListener("DOMContentLoaded", () => {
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
  let currentRole, disclosures = [], utilitiesMounted = false, navigationEpoch=0;
  let lastRenderRole="",advisoryGranted=false,advisoryKey="",advisoryEpoch=0,renderedLocation="";
  // Task/student IDs may change as teachers grade; those do not change the menu.
  const navigationLocation=()=>{
    const query=new URLSearchParams(location.search),keys=["schoolId","workspace","view","kind","offering","offeringId","subjectId","subject","legacy"];
    return JSON.stringify([location.pathname,location.hash||"",...keys.map(key=>query.get(key)||"")]);
  };
  const renderNavigation = async userRole => {
  const turn=++navigationEpoch;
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
  const {buildNavigationIA}=await import("./navigation-ia.mjs?v=1ac0f47bf385");
  if(turn!==navigationEpoch)return;
  const ia=buildNavigationIA({
    isStudent,isSuperAdmin,isSchoolAdmin,isRegistrar,isPlatformOwner,
    hasSchoolTeacher,hasSchoolStudent,v4OnlyTeacher,v4OnlyStudent,platformTestMode,hasAdvisory:advisoryGranted
  });
  const {groups,currentArea,currentPage,currentRoute,workspaceRoute,homeRoute,homeLabel,roleLabel,
    workspaceSections,activeWorkspaceId}=ia;
  currentRole=ia.systemDefault?"platformowner":ia.studentView?"student":ia.schoolAdminView?"schooladmin":
    ia.registrarView?"registrar":"teacher";
  const escapeHTML = value => String(value??"").replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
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
    return `<article class="av-workspace-card${active?" is-active":""}">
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

  const publicResourceMarkup=ia.publicResources.map(item=>
    `<a class="av-public-resource-link" href="${escapeHTML(item.route)}">${escapeHTML(item.label)}</a>`).join("");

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
        #adminerva-nav .av-center-group{flex:none}
        #adminerva-nav .av-center-group>summary{display:flex;align-items:center;gap:.35rem;white-space:nowrap;overflow-wrap:normal;word-break:normal}
      }
      #adminerva-nav .av-workspace-menu{
        width:min(72rem,calc(100vw - 2rem));
        max-height:calc(100dvh - 5.5rem);
      }
      #adminerva-nav .av-workspace-section{padding:.58rem}
      #adminerva-nav .av-workspace-card{min-height:0;padding:.55rem .65rem}
      #adminerva-nav .av-workspace-card-main{display:flex;min-height:44px;justify-content:center}
      #adminerva-nav .av-workspace-card{padding:0}
      #adminerva-nav .av-workspace-card-main:focus-visible{outline:2px solid #22d3ee;outline-offset:-2px}
      #adminerva-nav .av-nav-task-link{overflow-wrap:anywhere}
      #adminerva-nav .av-module-label{min-height:44px}
      #adminerva-nav .av-workspace-menu{overscroll-behavior:contain}
      #adminerva-nav .av-public-resources{border-block:1px solid #334155;padding:.65rem 0;margin:.25rem 0 .65rem}
      #adminerva-nav .av-public-resource-list{display:flex;flex-wrap:wrap;gap:.4rem}
      #adminerva-nav .av-public-resource-link{display:inline-flex;align-items:center;min-height:44px;padding:.4rem .7rem;border:1px solid #475569;border-radius:.55rem;color:#e2e8f0;font-size:.82rem;font-weight:650;text-decoration:none}
      #adminerva-nav .av-public-resource-link:hover,#adminerva-nav .av-public-resource-link:focus-visible{background:#164e63;color:white;outline:2px solid #22d3ee;outline-offset:1px}
      @media(max-width:767px){#adminerva-nav .av-public-resource-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}#adminerva-nav .av-public-resource-link{white-space:normal;overflow-wrap:anywhere}}
      @media(max-width:767px){
        #adminerva-nav .av-workspace-card-main{min-height:48px;padding:.6rem .7rem}
        #adminerva-nav .av-workspace-card-description{-webkit-line-clamp:2}
        #adminerva-nav .av-workspace-accordion-section>summary:focus-visible{outline:2px solid #22d3ee;outline-offset:-2px}
        #adminerva-nav #av-mobile-nav>details>summary>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
      }
      #adminerva-nav .av-workspace-card-description{-webkit-line-clamp:1}
      #adminerva-nav .av-workspace-quicklinks{display:none!important}
      #adminerva-nav .av-active-workspace{text-decoration:none}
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
            <a href="${homeRoute}" class="av-nav-home flex items-center gap-2 min-h-10 rounded-lg" aria-label="Adminerva · ${homeLabel}"${activePage === "home" ? ' aria-current="page"' : ""}>
              <span class="av-brand-mark"><img src="assets/adminerva-brand-badge-192.png" alt="" width="32" height="32" class="h-8 w-8 object-contain"></span>
              <span class="av-nav-wordmark hidden sm:inline font-extrabold tracking-wide">ADMINERVA</span>
              <span class="av-nav-home-label text-sm font-semibold text-cyan-100">${escapeHTML(homeLabel)}</span>
            </a>
            <details class="av-module-switcher relative group">
              <summary class="av-module-label flex items-center gap-2 list-none cursor-pointer rounded-lg px-3 py-2 min-h-10 text-sm font-bold text-cyan-100 border border-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400" aria-label="Switch workspace">
                <span>Workspaces</span><span aria-hidden="true">▾</span>
              </summary>
              <div class="av-nav-menu-panel av-workspace-menu absolute left-0 top-full mt-2 z-[110] rounded-xl bg-slate-900 border border-slate-600 shadow-2xl">
                <div class="av-workspace-menu-head">
                  <div>
                    <p class="av-workspace-menu-eyebrow">Workspaces</p>
                    <p class="av-workspace-menu-caption">Choose a major Adminerva area.</p>
                  </div>
                </div>
                <section class="av-public-resources" aria-label="Apps and public resources">
                  <p class="av-workspace-menu-eyebrow">Apps &amp; public resources</p>
                  <div class="av-public-resource-list">${publicResourceMarkup}</div>
                </section>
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
            <a href="${workspaceRoute||homeRoute}" class="av-active-workspace block max-w-full truncate px-3 pt-1 text-[11px] uppercase tracking-[.16em] font-extrabold text-cyan-300 hover:text-cyan-200" aria-label="${escapeHTML(currentArea)} workspace">${escapeHTML(currentArea)}</a>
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
                <a href="downloads.html" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Apps &amp; Downloads</a>
                <a href="issues.html" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">My reports & support</a>
                <a href="wiki.html#privacy" class="av-account-action block rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800">Privacy</a>
                <button type="button" id="signOutBtn" class="av-account-action w-full text-left rounded-lg px-3 py-2 text-sm text-slate-100 hover:bg-slate-800 border-t border-slate-700">Sign out</button>
              </div>
            </details>
          </div>
        </div>
        <div id="av-mobile-nav" class="xl:hidden border-t border-slate-700"></div>
      </div>
    </nav>`;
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
    if(!item[2]||meta.future){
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
    const label=document.createElement("span");label.textContent=item[1];row.append(label);appendStatus(row,meta);link.append(row);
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
  if(mobile){
    mobile.replaceChildren();mobile.hidden=!groups.length;
    if(groups.length){
      const details=document.createElement("details");details.id="av-mobile-staff-menu";
      const summary=document.createElement("summary");
      summary.className="flex items-center justify-between px-4 sm:px-6 py-3 font-bold text-sm text-cyan-100 min-h-11 cursor-pointer";
      summary.innerHTML="<span class=\"truncate\">"+escapeHTML(currentArea)+"</span><span class=\"text-slate-400 font-semibold truncate\">"+escapeHTML(currentPage)+" ▾</span>";details.append(summary);
      const panel=document.createElement("div");
      panel.className="av-nav-mobile-panel bg-slate-900 border-t border-slate-700 px-3 py-3 max-h-[65dvh] overflow-y-auto overscroll-contain space-y-2";
      panel.append(...groups.map(group=>makeGroup(group,true)));
      details.append(panel);mobile.append(details);
    }else mobile.hidden=true;
  }

  // Native disclosures support touch and keyboard. Peer menus close each other;
  // nested mobile groups keep the parent menu open.
  disclosures = [...root.querySelectorAll("details")];
  for (const details of disclosures) details.addEventListener("toggle", () => {
    if (!details.open) return;
    for (const other of disclosures) if (other !== details && !other.contains(details) && !details.contains(other)) other.open = false;
  });
  if (utilitiesMounted) return;
  utilitiesMounted = true;
  const reportButton = root.querySelector('button[title="Report Issue"]');
  if (reportButton) import("./information-menu.mjs?v=1.4.0")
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
    import("./notifications.mjs?v=20261208-native-route1").then(module => module.mountNotificationCenter())
      .catch(error => console.warn("Notification center unavailable:", error));
  }
  import("./account-context-switcher.mjs?v=1ac0f47bf385")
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
});