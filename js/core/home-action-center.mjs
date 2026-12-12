/** The role Home action projection consumes the existing navigation model and
 * notification subscription. No independent task store, reads or mutations. */
const definitions=[
  ["student",[
    ["classroom","assignments","Assignments","Review available work, submission status and feedback."],
    ["student-progress","my-grades","My Grades","Review results released by your teachers."],
    ["classroom","all-classes","My Classes","Open your assigned classes."]
  ]],
  ["teacher",[
    ["classroom","assessment-review","Review & Grade","Review submitted work and release results when permitted."],
    ["classroom","class-record","Class Record","Continue your official class records."],
    ["advisory","advisory-attendance","Advisory Attendance","Review the official daily attendance workflow."],
    ["classroom","schedule","Teaching Schedule","Review your assigned class meetings."]
  ]],
  ["registrar",[
    ["registrar","admissions","Admissions Queue","Review applications and requirements."],
    ["registrar","registrar-requests","Document Requests","Review the school-wide request queue."],
    ["registrar","records-release","Ready for Release","Review documents marked ready."],
    ["registrar","registrations","Current Registrations","Review official student placement."]
  ]],
  ["schooladmin",[
    ["school-admin","school-operations","School Operations","Review verified school exceptions and dashboard source status."],
    ["school-admin","admissions","Admissions Queue","Review pending admissions."],
    ["school-admin","registrar-requests","Document Requests","Review authorized requests."],
    ["school-admin","attendance-oversight","Attendance Oversight","Review advisory attendance completion."],
    ["school-admin","class-record-oversight","Class Records","Review Class Record finalization and release."]
  ]],
  ["platformowner",[
    ["platform-admin","operations-center","Operations Center","Review platform health and incidents."],
    ["platform-admin","system-schools","School Registry","Review institution lifecycle."],
    ["platform-admin","platform-logs","System Logs","Investigate platform diagnostics."]
  ]]
];
export function homeActionLinks(ia){
  const role=ia.systemDefault?"platformowner":ia.studentView?"student":ia.schoolAdminView?"schooladmin":ia.registrarView?"registrar":"teacher";
  const applicable=new Set([role]);
  // A combined role can also use assigned teaching workflows when present.
  if(!ia.systemDefault&&!ia.studentView&&ia.workspaces.some(w=>w.id==="classroom"))applicable.add("teacher");
  const seen=new Set(),rows=[];
  for(const [kind,items] of definitions.filter(([kind])=>applicable.has(kind)).sort(([a],[b])=>Number(b===role)-Number(a===role))){
    for(const [workspaceId,id,title,description] of items){
      const workspace=ia.workspaces.find(w=>w.id===workspaceId);
      const item=workspace?.groups.flatMap(g=>g.items).find(i=>i[0]===id);
      if(!item?.[2]||item[3]?.future||item[2].startsWith("future-workspace.html")||seen.has(item[2]))continue;
      seen.add(item[2]);rows.push({title,description,route:item[2],workspace:workspace.label});
    }
  }
  return rows;
}
export function summarizeSchoolActionNotices(items,{schoolId,readKeys=new Set(),muted=new Set()}={}){
  const counts={assessment:0,submission:0,grade:0,grading:0};
  if(!schoolId)return counts;
  for(const item of items||[]){
    if(item.schoolId!==schoolId||!Object.hasOwn(counts,item.type)||item.history||item.readAt||muted.has(item.type)||readKeys.has("saved:"+item.id))continue;
    counts[item.type]++;
  }
  return counts;
}
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
let active=null;
const adopted=new Map();
// Keep the existing controllers, live nodes, event handlers, loading/error
// states and refresh controls. Home changes layout only; no queue cloning.
export function actionSourceMatches(source,scope){
  return Boolean(scope?.uid&&source?.homeActionSourceUid===scope.uid&&
    (source.homeActionSourceSchool||"")===(scope.schoolId||"")&&
    source.homeActionSourceRole===scope.role);
}
function restoreSources(){
  for(const [node,marker] of adopted){
    if(marker.parentNode)marker.replaceWith(node);
    adopted.delete(node);
  }
}
function hideActionCenter(){
  restoreSources();
  if(active?.host)active.host.hidden=true;
  active=null;
}
function contextCurrent(){
  if(!active)return false;
  const {root,host,scope}=active;
  return host.isConnected&&!root.hidden&&root.dataset.verifiedAccountUid===scope.uid&&
    (root.dataset.verifiedSchoolId||"")===(scope.schoolId||"")&&root.dataset.verifiedRole===scope.role;
}
function refreshSources(){
  if(!active)return;
  if(!contextCurrent()){hideActionCenter();return;}
  const {root,scope,host}=active,slot=host.querySelector("[data-action-sources]");
  if(!slot)return;
  const eligible=node=>!root.dataset.platformViewSchool&&actionSourceMatches(node.dataset,scope);
  for(const [node,marker] of adopted){
    if(!eligible(node)){
      if(marker.parentNode)marker.replaceWith(node);
      adopted.delete(node);
    }
  }
  for(const source of document.querySelectorAll("main [data-home-action-source]")){
    if(!eligible(source)||adopted.has(source))continue;
    const marker=document.createComment("Adminerva Action Center source location");
    source.before(marker);adopted.set(source,marker);slot.append(source);
  }
  slot.hidden=!slot.children.length;
}
function renderNotices(){
  if(!active)return;
  const {root,host,snapshot,scope}=active;
  if(!contextCurrent()){hideActionCenter();return;}
  const notice=host.querySelector("[data-action-notices]");
  notice.replaceChildren();
  if(root.dataset.platformViewSchool||!scope.schoolId){notice.append(el("p","","School-specific notice summaries require an admitted school context. Use the authorized work queues above."));return;}
  const data=snapshot(scope);
  if(!data||data.status==="loading"){notice.append(el("p","","Checking recent school notices…"));return;}
  if(data.status!=="ready"){notice.append(el("p","","Recent school notices are temporarily unavailable or cached. Open the relevant work queue to confirm current status."));return;}
  const labels={assessment:"Assessment notices",submission:"Submission notices",grade:"Grade notices",grading:"Review notices"};
  const list=el("div","av-action-notice-list");
  for(const [type,label] of Object.entries(labels)){const count=data.counts[type];if(count>0)list.append(el("span","",count+" unread "+label.toLowerCase()));}
  if(list.childNodes.length)notice.append(list);
  else notice.append(el("p","","No unread action notices in the latest loaded school notification window."));
  const toggle=document.getElementById("av-alert-toggle");
  if(toggle){const button=el("button","av-action-notice-button","Open notifications");button.type="button";button.addEventListener("click",()=>{if(toggle.getAttribute("aria-expanded")!=="true")toggle.click();toggle.focus();});notice.append(button);}
}
export function updateHomeActionCenter(root,ia,snapshot){
  const main=document.querySelector("main"),path=location.pathname.split("/").pop(),landing=ia.homeRoute?.split(/[?#]/)[0];
  const admitted=main&&root.dataset.verifiedAccountUid&&root.dataset.verifiedRole&&ia.activeWorkspaceId==="home"&&path===landing;
  let host=document.getElementById("action-center");
  if(!admitted){hideActionCenter();if(host)host.hidden=true;return;}
  const scope={uid:root.dataset.verifiedAccountUid,schoolId:root.dataset.verifiedSchoolId,role:root.dataset.verifiedRole};
  if(!host){
    const style=el("style");style.textContent=".av-home-action-center{margin:1rem 0;padding:clamp(.85rem,2vw,1.25rem);border:1px solid #cbd5e1;border-radius:1rem;background:#fff;color:#172b43;scroll-margin-top:8rem;min-width:0}.av-home-action-center[hidden]{display:none!important}.av-home-action-center h2{font-size:1.15rem;font-weight:800;margin:0 0 .35rem}.av-home-action-center h3{font-size:.85rem;font-weight:750;margin:.85rem 0 .35rem}.av-home-action-center p{font-size:.82rem;color:#475569;line-height:1.5}.av-action-source-stack{display:grid;gap:.75rem;margin:.85rem 0;min-width:0}.av-action-source-stack[hidden]{display:none!important}.av-action-source-stack>.av-home-pulse{margin:0}.av-action-link-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:.6rem;margin:.75rem 0}.av-action-link-card{display:grid;gap:.2rem;min-height:64px;padding:.75rem;border:1px solid #cbd5e1;border-radius:.65rem;color:#172b43;text-decoration:none;overflow-wrap:anywhere}.av-action-link-card strong{font-size:.9rem;font-weight:750}.av-action-link-card small{font-size:.75rem;color:#475569}.av-action-link-card:hover,.av-home-action-center :is(a,button):focus-visible{outline:2px solid #0369a1;outline-offset:2px}.av-action-notice-list{display:flex;flex-wrap:wrap;gap:.4rem}.av-action-notice-list span{font-size:.8rem;padding:.4rem .6rem;background:#f1f5f9;border-radius:.4rem}.av-action-notice-button{display:block;min-height:44px;margin-top:.5rem;padding:.5rem .75rem;color:#075985;text-decoration:underline;background:transparent;border:0;font-weight:700;font-size:.8rem}";
    document.head.append(style);host=el("section","av-home-action-center");host.id="action-center";host.setAttribute("aria-labelledby","av-action-center-heading");
    const slot=main.querySelector('[data-home-slot="resume"],[data-student-home-slot="resume"]');
    const registrarOverview=path==="school-enrollment.html"?document.getElementById("en-overview"):null;
    if(registrarOverview)registrarOverview.prepend(host);else if(slot)slot.after(host);else{const header=main.querySelector(":scope > header");if(header)header.after(host);else main.prepend(host);}
  }
  host.hidden=false;
  if(!host.querySelector("[data-action-sources]")){
    const heading=el("h2","","Action Center");heading.id="av-action-center-heading";
    const intro=el("p","","Open the queues relevant to your role. The source workspace confirms which tasks are outstanding.");
    const grid=el("div","av-action-link-grid");grid.dataset.actionLinks="";
    const sources=el("div","av-action-source-stack");sources.dataset.actionSources="";sources.hidden=true;
    const notice=el("div");notice.dataset.actionNotices="";notice.setAttribute("role","status");
    host.append(heading,intro,sources,grid,el("h3","","Recent school action notices"),
      el("p","","Unread notices are not outstanding-task counts. Only the latest loaded notification window is summarized."),notice);
  }
  const grid=host.querySelector("[data-action-links]");
  const links=homeActionLinks(ia),signature=JSON.stringify(links);
  if(grid.dataset.signature!==signature){
    grid.replaceChildren();grid.dataset.signature=signature;
    for(const item of links){const link=el("a","av-action-link-card");link.href=item.route;link.append(el("strong","",item.title),el("small","",item.description));grid.append(link);}
  }
  active={root,host,snapshot,scope};refreshSources();renderNotices();
  if(location.hash==="#action-center"&&!host.closest("[hidden]"))host.scrollIntoView({block:"start"});
}
if(typeof document!=="undefined"){
  document.addEventListener("adminerva:action-notices-changed",renderNotices);
  document.addEventListener("adminerva:action-source-changed",refreshSources);
}
