/** Shared command finder: index only the current verified navigation model.
 * Store stable workspace identifiers, never URLs, record names or private IDs.
 */
export function navigationPreferenceKey(dataset){
  if(!dataset?.verifiedRole||!dataset?.verifiedAccountUid)return "";
  return ["Adminerva_nav_shortcuts_v1",dataset.verifiedAccountUid,dataset.verifiedSchoolId||"",dataset.verifiedRole,dataset.platformTestMode||"",dataset.platformAssistMode||""].map(encodeURIComponent).join(":");
}
export function commandCatalog(ia){
  const entries=[],seen=new Map();
  const categories=new Map((ia.workspaceSections||[]).flatMap(section=>section.items.map(workspace=>[workspace.id,section.label])));
  const add=(workspace,group,title,route,meta={},id="")=>{
    if(typeof route!=="string"||!/^[a-z0-9-]+\.html(?:[?#].*)?$/i.test(route) )return;
    if(meta.future&&!meta.preview)return;
    const preview=meta.preview===true||route.startsWith("future-workspace.html");
    if(preview&&!ia.navigationPreview)return;
    const searchText=[title,workspace.label,categories.get(workspace.id)||"",group,meta.tip||"",workspace.description||""].join(" ").toLowerCase();
    if(seen.has(route)){seen.get(route).searchText+=" "+searchText;return;}
    const entry={workspaceId:workspace.id,title,group,workspace:workspace.label,route,preview,id,searchText};seen.set(route,entry);entries.push(entry);
  };
  for(const workspace of ia.workspaces||[]){
    const hasExisting=workspace.groups.some(group=>group.items.some(item=>item[2]&&!item[3]?.future));
    if(hasExisting)add(workspace,"Workspace",workspace.label,workspace.route,{},"workspace");
    for(const group of workspace.groups)for(const item of group.items)add(workspace,group.name,item[1],item[2],item[3],item[0]);
  }
  return entries;
}
export function searchCommands(entries,query,limit=30){
  const terms=String(query||"").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if(!terms.length)return entries.slice(0,limit);
  const phrase=terms.join(" ");
  return entries.filter(item=>terms.every(term=>item.searchText.includes(term))).map((item,index)=>({item,index,rank:item.title.toLowerCase()===phrase?0:item.title.toLowerCase().startsWith(phrase)?1:item.title.toLowerCase().includes(phrase)?2:3})).sort((a,b)=>a.rank-b.rank||a.index-b.index).slice(0,limit).map(row=>row.item);
}
export function shortcutWorkspaces(ia){
  return (ia.workspaces||[]).filter(w=>w.id!=="home"&&!String(w.route).startsWith("future-workspace.html")&&w.groups.some(g=>g.items.some(i=>i[2]&&!i[3]?.future)));
}
export function normalizeShortcuts(value,workspaces){
  const allowed=new Set(workspaces.map(w=>w.id));
  const clean=(ids,limit)=>Array.isArray(ids)?[...new Set(ids.filter(id=>typeof id==="string"&&allowed.has(id)))].slice(0,limit):[];
  return {favorites:clean(value?.favorites,8),recent:clean(value?.recent,6)};
}
export function recordWorkspace(value,workspaces,id){
  const state=normalizeShortcuts(value,workspaces);
  if(workspaces.some(w=>w.id===id))state.recent=[id,...state.recent.filter(x=>x!==id)].slice(0,6);
  return state;
}
const memory=new Map();
function readState(key,workspaces){
  let value=memory.get(key);
  if(!value)try{value=JSON.parse(localStorage.getItem(key)||"null");}catch{}
  return normalizeShortcuts(value,workspaces);
}
function writeState(key,state){
  if(!key)return;
  memory.set(key,state);
  try{localStorage.setItem(key,JSON.stringify(state));}catch{}
}
let instance=null;
const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el;};
function buildFinder(){
  const style=node("style");style.textContent=
  ".av-command-dialog{width:min(600px,calc(100% - 1rem));max-height:88dvh;margin:auto;padding:0;border:1px solid #94a3b8;border-radius:1rem;background:#fff;color:#172b43;box-shadow:0 24px 70px #0f172a77;overflow:auto;overscroll-behavior:contain;font:inherit}.av-command-dialog::backdrop{background:#0f172ab0}.av-command-head{display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:1rem}.av-command-dialog h2{font-size:1.1rem;font-weight:800;margin:0}.av-command-dialog button{min-height:44px;padding:.45rem .7rem;border:1px solid #cbd5e1;border-radius:.55rem;background:#f8fafc;color:#172b43;font:inherit;font-size:.8rem;cursor:pointer}.av-command-dialog input{display:block;width:calc(100% - 2rem);margin:0 1rem .5rem;border:1px solid #94a3b8;border-radius:.65rem;padding:.7rem;font:inherit;color:#172b43;background:white;min-height:44px}.av-command-status{margin:.3rem 1rem;color:#475569;font-size:.8rem}.av-command-results{padding:.3rem .65rem .75rem;display:grid;gap:.3rem}.av-command-row{display:flex;align-items:center;gap:.35rem;min-width:0}.av-command-link{flex:1;min-width:0;display:grid;gap:.15rem;padding:.65rem .75rem;text-decoration:none;border-radius:.55rem;color:#172b43;overflow-wrap:anywhere;min-height:44px;font-size:.9rem}.av-command-link strong{font-weight:700}.av-command-link small{font-size:.72rem;color:#475569}.av-command-link[data-active=true],.av-command-link:hover{background:#e0f2fe}.av-command-dialog :is(a,button,input):focus-visible{outline:2px solid #0369a1;outline-offset:2px}.av-command-subheading{font-size:.78rem;font-weight:750;color:#475569;padding:.55rem .75rem .1rem}.av-command-footer{position:sticky;bottom:0;background:#fff;border-top:1px solid #e2e8f0;padding:.7rem 1rem;font-size:.72rem;color:#475569}.av-command-row button{flex:none}.av-command-dialog [hidden]{display:none!important}";
  document.head.append(style);
  const dialog=node("dialog","av-command-dialog");dialog.setAttribute("aria-label","Find a workspace tool");
  const header=node("div","av-command-head"),heading=node("h2","","Find a workspace tool"),close=node("button","","Close");close.type="button";header.append(heading,close);
  const search=node("input");search.type="search";search.placeholder="Search pages, tools or workspaces…";search.autocomplete="off";search.setAttribute("aria-label","Search navigation");
  const status=node("p","av-command-status");status.setAttribute("role","status");
  const results=node("div","av-command-results");results.setAttribute("aria-label","Matching navigation destinations");
  const footer=node("div","av-command-footer","↑ ↓ to select · Enter to open · Esc to close. Search covers navigation, not private records.");
  dialog.append(header,search,status,results,footer);document.body.append(dialog);
  let root=null,key="",ia=null,workspaces=[],entries=[],state={favorites:[],recent:[]},returnFocus=null,active=0,links=[];
  const valid=()=>Boolean(key&&root&&!root.hidden&&root.isConnected&&navigationPreferenceKey(root.dataset)===key&&!document.body.classList.contains("hidden")&&!document.body.inert);
  const restore=()=>{const target=returnFocus;returnFocus=null;if(target?.isConnected&&target.getClientRects().length)target.focus({preventScroll:true});};
  const dismiss=()=>{if(dialog.open)dialog.close();restore();};
  const mark=()=>links.forEach((link,index)=>link.dataset.active=String(index===active));
  const render=()=>{
    results.replaceChildren();links=[];active=0;if(!valid())return;
    const addHeading=label=>results.append(node("div","av-command-subheading",label));
    const addRow=(title,description,route,workspaceId="",canPin=false)=>{
      const row=node("div","av-command-row"),link=node("a","av-command-link");link.href=route;link.append(node("strong","",title),node("small","",description));row.append(link);links.push(link);
      if(canPin){const selected=state.favorites.includes(workspaceId),pin=node("button","",selected?"Unpin":"Pin");pin.type="button";pin.setAttribute("aria-pressed",String(selected));pin.setAttribute("aria-label",(selected?"Unpin ":"Pin ")+title);pin.addEventListener("click",()=>{
        if(!valid())return;
        state.favorites=selected?state.favorites.filter(id=>id!==workspaceId):[workspaceId,...state.favorites].slice(0,8);
        writeState(key,state);renderShortcuts();render();search.focus();
      });row.append(pin);}
      results.append(row);
    };
    const query=search.value.trim();
    if(!query){
      const shortcuts=(label,ids)=>{const rows=ids.map(id=>workspaces.find(w=>w.id===id)).filter(Boolean);if(!rows.length)return;addHeading(label);for(const w of rows)addRow(w.label,"Workspace",w.route,w.id,true);};
      shortcuts("Favorites",state.favorites);shortcuts("Recent workspaces",state.recent.filter(id=>!state.favorites.includes(id)));
      addHeading("All workspaces");
      for(const w of workspaces)addRow(w.label,"Workspace",w.route,w.id,true);
      addHeading("Available tools");
    }
    const matches=searchCommands(entries,query,query?30:12);
    for(const item of matches)addRow(item.title,[item.workspace,item.group,item.preview?"Planned preview":""].filter(Boolean).join(" · "),item.route,item.workspaceId,false);
    status.textContent=query?matches.length+" matching destinations"+(matches.length===30?" · refine your search":""):"Pin commonly used workspaces or search for a tool.";
    if(!links.length)results.append(node("p","av-command-status","No matching destinations in your current workspace access."));
    mark();
  };
  const open=trigger=>{
    if(!valid()||dialog.open||document.querySelector("dialog[open], [aria-modal=true]:not([hidden])"))return;
    returnFocus=trigger||document.activeElement;search.value="";dialog.showModal();render();search.focus();
  };
  close.addEventListener("click",dismiss);
  dialog.addEventListener("cancel",event=>{event.preventDefault();dismiss();});
  dialog.addEventListener("close",restore);
  dialog.addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();dismiss();}},true);
  dialog.addEventListener("click",event=>{if(event.target===dialog)dismiss();else if(event.target.closest("a[href]")&&!valid()){event.preventDefault();dismiss();}});
  search.addEventListener("input",render);
  search.addEventListener("keydown",event=>{
    if(!valid()||!links.length)return;
    if(event.key==="ArrowDown"||event.key==="ArrowUp"){event.preventDefault();active=(active+(event.key==="ArrowDown"?1:-1)+links.length)%links.length;mark();links[active]?.scrollIntoView({block:"nearest"});}
    else if(event.key==="Enter"){event.preventDefault();links[active]?.click();}
  });
  document.addEventListener("keydown",event=>{
    if(event.defaultPrevented||!valid()||event.altKey||event.shiftKey||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=="k")return;
    if(!dialog.open&&document.querySelector("dialog[open]"))return;
    event.preventDefault();if(dialog.open)dismiss();else open();
  });
  document.addEventListener("click",event=>{
    const trigger=event.target.closest?.("[data-navigation-command],[data-home-jump]");
    if(!trigger||!valid())return;event.preventDefault();open(trigger);
  });
  const renderShortcuts=()=>{
    const host=root.querySelector("[data-command-shortcuts]");
    if(host){host.replaceChildren();for(const [label,ids] of [["Favorites",state.favorites],["Recent",state.recent.filter(id=>!state.favorites.includes(id))]]){
      const rows=ids.map(id=>workspaces.find(w=>w.id===id)).filter(Boolean);if(!rows.length)continue;
      const section=node("div","av-command-quick-group");section.append(node("strong","",label));
      const row=node("div","av-command-quick-links");for(const w of rows){const a=node("a","",w.label);a.href=w.route;row.append(a);}section.append(row);host.append(section);
    }}
  };
  return {update(nextRoot,nextIA){
    const nextKey=navigationPreferenceKey(nextRoot.dataset);
    if(key!==nextKey&&dialog.open)dismiss();
    root=nextRoot;key=nextKey;ia=nextIA;workspaces=shortcutWorkspaces(ia);entries=commandCatalog(ia);
    if(!key){if(dialog.open)dismiss();return;}
    state=readState(key,workspaces);
    if(!location.pathname.endsWith("/future-workspace.html")&&!ia.navigationPreview)state=recordWorkspace(state,workspaces,ia.activeWorkspaceId);
    writeState(key,state);
    document.querySelectorAll("[data-home-jump]").forEach(button=>{button.disabled=false;button.setAttribute("aria-haspopup","dialog");});
    if(dialog.open){if(valid())render();else dismiss();}
    renderShortcuts();
  }};
}
export function updateNavigationFinder(root,ia){
  if(typeof HTMLDialogElement==="undefined")return;
  if(!navigationPreferenceKey(root.dataset)){instance?.update(root,ia);return;}
  instance??=buildFinder();instance.update(root,ia);
}
