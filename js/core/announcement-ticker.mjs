import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAnnouncements");
const platformApi=httpsCallable(getFunctions(app,"asia-southeast1"),"platformAnnouncements");
const mounted=new WeakMap(),REFRESH_MS=300000;
const motion=()=>matchMedia("(prefers-reduced-motion: reduce)").matches||document.documentElement.dataset.adminervaReduceMotion==="true";
const mobile=()=>matchMedia("(max-width: 767px)").matches;
function installStyle(){
  if(document.getElementById("av-ticker-style"))return;
  const style=document.createElement("style");style.id="av-ticker-style";
  style.textContent=`
    #av-announcement-ticker[hidden]{display:none!important}
    #av-announcement-ticker{display:flex;align-items:center;gap:.5rem;min-height:27px;margin-inline:clamp(.5rem,2vw,1.5rem);padding:0 .35rem;border-top:1px solid #334155;color:#dbeafe;font-size:.75rem;line-height:1.3;min-width:0}
    #av-announcement-ticker .av-ticker-label{color:#67e8f9;font-size:.68rem;font-weight:800;letter-spacing:.04em;flex:none}
    #av-announcement-ticker[data-priority="important"] .av-ticker-label{color:#fcd34d}
    #av-announcement-ticker[data-priority="urgent"] .av-ticker-label{color:#fca5a5}
    #av-announcement-ticker .av-ticker-link{display:block;overflow:hidden;white-space:nowrap;min-width:0;flex:1;color:inherit;text-decoration:none}
    #av-announcement-ticker .av-ticker-copy{display:inline-block;max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}
    #av-announcement-ticker .av-ticker-copy[data-moving="true"]{max-width:none;animation:av-ticker-pass 15s linear both}
    #av-announcement-ticker:hover .av-ticker-copy,#av-announcement-ticker:focus-within .av-ticker-copy,#av-announcement-ticker[data-paused="true"] .av-ticker-copy{animation-play-state:paused}
    #av-announcement-ticker .av-ticker-control{flex:none;min-width:2rem;min-height:27px;background:transparent;color:#dbeafe;border:0;border-radius:.25rem;cursor:pointer}
    #av-announcement-ticker :focus-visible{outline:2px solid #67e8f9;outline-offset:1px}
    @keyframes av-ticker-pass{from{transform:translateX(var(--av-ticker-distance,300px))}to{transform:translateX(-100%)}}
    @media(max-width:767px){#av-announcement-ticker{min-height:38px}#av-announcement-ticker .av-ticker-control{min-height:36px;min-width:36px}}
    @media(prefers-reduced-motion:reduce){#av-announcement-ticker .av-ticker-copy{animation:none!important;max-width:100%!important}}
    html[data-adminerva-reduce-motion="true"] #av-announcement-ticker .av-ticker-copy{animation:none!important;max-width:100%!important}
  `;document.head.append(style);
}
export function mountAnnouncementTicker(root){
  if(mounted.has(root)){mounted.get(root).sync();return;}
  installStyle();
  let key="",schoolId="",uid="",items=[],index=0,version=0,offset=0,lastFetch=0,loading=false,paused=false,shownAt=0,host=null,shownId="",contextPending=false,schoolOverride=null;
  function context(){
    const id=schoolOverride??root.dataset.verifiedSchoolId??"",account=root.dataset.verifiedAccountUid||"";
    return contextPending||!account||auth.currentUser?.uid!==account?null:{id:root.dataset.platformAdmin==="true"?"":id,account};
  }
  const serverNow=()=>Date.now()+offset;
  function hide(){if(host){host.hidden=true;host.replaceChildren();}shownId="";}
  function clear(){version++;key="";schoolId="";uid="";items=[];index=0;lastFetch=0;loading=false;hide();}
  function eligible(){
    const now=serverNow();
    return items.filter(item=>Number.isFinite(item.tickerUntil)&&item.tickerUntil>now&&(item.expiresAt==null||item.expiresAt>now));
  }
  function show(force=false){
    const nextHost=root.querySelector("#av-announcement-ticker");
    if(nextHost!==host){hide();host=nextHost;force=true;}
    if(!host)return;
    const live=eligible();
    if(!live.length||!key||!lastFetch||Date.now()-lastFetch>REFRESH_MS){hide();return;}
    index%=live.length;const item=live[index];
    if(!force&&shownId===item.scope+":"+item.announcementId)return;
    const label=document.createElement("span");label.className="av-ticker-label";label.textContent=(item.priority==="urgent"?"URGENT · ":item.priority==="important"?"IMPORTANT · ":"")+(item.scope==="platform"?"PLATFORM":"SCHOOL");
    host.dataset.priority=item.priority||"normal";
    const link=document.createElement("a");link.className="av-ticker-link";
    link.href=item.scope==="platform"?"platform-announcements.html?notice="+encodeURIComponent(item.announcementId):"school-announcements.html?schoolId="+encodeURIComponent(schoolId)+"&notice="+encodeURIComponent(item.announcementId);
    link.setAttribute("aria-label",label.textContent+" announcement: "+item.title);
    const copy=document.createElement("span");copy.className="av-ticker-copy";copy.textContent=item.title;
    link.append(copy);
    const control=document.createElement("button");control.type="button";control.className="av-ticker-control";
    const updateControl=()=>{control.textContent=motion()?"›":paused?"▶":"Ⅱ";control.setAttribute("aria-label",motion()?"Next announcement":paused?"Resume announcement ticker":"Pause announcement ticker");if(motion())control.removeAttribute("aria-pressed");else control.setAttribute("aria-pressed",String(paused));host.dataset.paused=String(paused);};
    control.addEventListener("click",()=>{if(motion()){index++;show(true);}else{paused=!paused;updateControl();}});
    host.replaceChildren(label,link,control);host.hidden=false;shownId=item.scope+":"+item.announcementId;shownAt=Date.now();updateControl();
    if(!mobile()&&!motion()){copy.style.setProperty("--av-ticker-distance",link.clientWidth+"px");copy.dataset.moving="true";copy.addEventListener("animationend",()=>{if(!paused&&host?.contains(copy)){index++;show(true);}});}
    else copy.dataset.moving="false";
  }
  async function refresh(){
    if(loading||!key||document.hidden||!navigator.onLine)return;
    loading=true;const run=version,requestSchool=schoolId,requestUid=uid;
    try{
      const requests=[platformApi({action:"ticker"}),requestSchool?api({schoolId:requestSchool,action:"ticker"}):Promise.resolve(null)];
      const [global,school]=await Promise.allSettled(requests);
      const current=context();
      if(run!==version||current?.id!==requestSchool||current?.account!==requestUid)return;
      const feeds=[global.status==="fulfilled"&&global.value?.data?.scope==="platform"?global.value.data:null,
        school.status==="fulfilled"&&school.value?.data?.scope==="school"&&school.value.data.schoolId===requestSchool?school.value.data:null].filter(Boolean);
      offset=Number.isFinite(feeds[0]?.serverNow)?feeds[0].serverNow-Date.now():0;
      items=feeds.flatMap(data=>Array.isArray(data.items)?data.items.filter(item=>typeof item.title==="string"&&typeof item.announcementId==="string").map(item=>({...item,scope:data.scope})):[]);
      const rank={urgent:0,important:1,normal:2};items.sort((a,b)=>(rank[a.priority]??2)-(rank[b.priority]??2)||a.tickerUntil-b.tickerUntil);
      lastFetch=Date.now();index=0;show(true);
    }catch{if(run===version){items=[];hide();lastFetch=Date.now();}}
    finally{if(run===version)loading=false;}
  }
  function sync(){
    const current=context(),next=current?current.account+"|"+current.id:"";
    if(next!==key){clear();if(current){key=next;schoolId=current.id;uid=current.account;void refresh();}}
    show();
  }
  mounted.set(root,{sync});
  onAuthStateChanged(auth,()=>{schoolOverride=null;clear();sync();});
  document.addEventListener("adminerva:role-ready",()=>{contextPending=false;schoolOverride=null;sync();});
  document.addEventListener("adminerva:school-ready",event=>{contextPending=false;schoolOverride=typeof event.detail?.schoolId==="string"?event.detail.schoolId:null;clear();sync();});
  document.addEventListener("adminerva:context-changed",()=>{contextPending=true;schoolOverride=null;clear();});
  window.addEventListener("online",()=>{sync();void refresh();});
  window.addEventListener("offline",()=>{items=[];hide();lastFetch=0;});
  window.addEventListener("pageshow",event=>{if(event.persisted){clear();sync();}});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){sync();if(!lastFetch||Date.now()-lastFetch>=REFRESH_MS)void refresh();}});
  window.addEventListener("resize",()=>show(true));
  setInterval(()=>{
    sync();if(document.hidden||!key)return;
    if(!lastFetch||Date.now()-lastFetch>=REFRESH_MS)void refresh();
    if(mobile()&&!motion()&&!paused&&Date.now()-shownAt>=8000&&!host?.matches(":hover,:focus-within")&&eligible().length>1){index++;show(true);}
  },1000);
  sync();
}
