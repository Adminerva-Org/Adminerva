import {platformWorkspaceAdmitted} from "./platform-operations-attention.mjs?v=20261225-resilience1";
import {staffRole} from "./staff-role.mjs?v=1.3.0";
import {resolveStaffRole} from "./staff-session.mjs?v=1.3.0";
/** Shared navigation, account access, reporting and release infrastructure: notifications. */
import { app, auth, db } from "./firebase-core.js?v=1.3.0";
import {notificationTarget,previewDestination,captureNotificationRoute,notificationRouteCurrent,savedNotificationTarget} from "./notification-routing.mjs?v=20261225-reminder1";
import {publishNativeUnreadBadge} from "./native-notification-badge.mjs";
import {notificationVisible,unreadNotificationCount} from "./notification-visibility.mjs?v=1.4.19";
import {historyDocId,historyRecord,mergeNotificationHistory,NOTIFICATION_HISTORY_LIMIT} from "./notification-history.mjs?v=20261225-reminder1";
import {loadPublicReleases,releaseNotifications} from "./patch-history.mjs?v=1.4.19";
import {announcementNotificationRows,isInstitutionalKey} from "./announcement-notification-feed.mjs?v=20261207-comms5";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import { collection, query, orderBy, limit, onSnapshot, doc, updateDoc, setDoc, serverTimestamp } from "./teaching-firestore.mjs?v=1.3.2";

let listenEpoch=0,pushEpoch=0,roleReady=false,notificationContextEpoch=0,openRequest=0,announcementEpoch=0,announcementKey="",announcementLoading=false,announcementFetched=0,announcementFeeds=[],schoolOverride=null,announcementContextPending=false,renderedAnnouncementKeys="";
const announcementApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAnnouncements"),platformAnnouncementApi=httpsCallable(getFunctions(app,"asia-southeast1"),"platformAnnouncements");
const state = { user:null, notifications:[], issues:[], submissions:[], gradingAlerts:[], history:[], unsubscribe:[], read:new Set(), filter:"all", search:"", muted:new Set(), errors:new Set(), open:false, pushState:null };
const isAdmin = () => staffRole(state.user)==="admin";
const isTeacher = () => staffRole(state.user)==="teacher";
const verifiedRole = () => isAdmin() ? "admin" : isTeacher() ? "teacher" : "student";
// Report alerts are authorization-filtered before reaching the visible inbox.
function platformReminderVisible(){return Boolean(roleReady&&state.user?.uid===auth.currentUser?.uid&&auth.currentUser?.emailVerified&&platformWorkspaceAdmitted(el("adminerva-nav")?.dataset,auth.currentUser.uid));}
function visibleForRole(item) {
  if(item?.type==="platform_incident")return platformReminderVisible();
  const match = String(item.target||"").match(/^issues[.]html[?]issue=([^&#]+)/);
  const id = item.sourceId || (match ? match[1] : "");
  const issue = state.issues.find(x=>x.id===id);
  return notificationVisible({
    ...item,
    reportCategory: item.reportCategory || issue?.category,
    reportAudience: item.reportAudience || issue?.audience
  },verifiedRole());
}
const el = id => document.getElementById(id);
const make = (tag, className, text) => {
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text!==undefined)node.textContent=String(text);
  return node;
};
const timeOf = value => value && typeof value.toDate==="function" ? value.toDate().getTime() : (value?.seconds||0)*1000;
const keyName = () => "Adminerva_notif_seen_"+(state.user?.uid||"anonymous");
const settingsKey = () => "Adminerva_notif_preferences_"+(state.user?.uid||"anonymous");
const historyKey=()=> "Adminerva_notif_history_"+(state.user?.uid||"anonymous");
function localHistory(){try{const data=JSON.parse(localStorage.getItem(historyKey())||"[]");return Array.isArray(data)?data:[]}catch{return []}}
function rememberLocal(record){try{const items=localHistory().filter(x=>x.sourceKey!==record.sourceKey);items.unshift(record);localStorage.setItem(historyKey(),JSON.stringify(items.slice(0,NOTIFICATION_HISTORY_LIMIT)));}catch{}}
function restorePreferences(){try{return new Set(JSON.parse(localStorage.getItem(settingsKey())||"[]"))}catch{return new Set()}}
function storePreferences(){try{localStorage.setItem(settingsKey(),JSON.stringify([...state.muted]))}catch{}}
const targetUrl = notificationTarget;
const routeContext=()=>({uid:state.user?.uid,authUid:auth.currentUser?.uid,epoch:listenEpoch,
  contextEpoch:notificationContextEpoch,href:location.href,roleReady,native:window.adminervaClient});
function restoreRead(){try{return new Set(JSON.parse(localStorage.getItem(keyName())||"[]"))}catch{return new Set()}}
function storeRead(){try{localStorage.setItem(keyName(),JSON.stringify([...state.read].slice(-400)))}catch{}}
function unread(item){return !item.history && !item.readAt && !state.read.has(item.key)}
function announcementContext(){
  const root=el("adminerva-nav"),uid=state.user?.uid;
  if(announcementContextPending||!uid||auth.currentUser?.uid!==uid||root?.dataset.verifiedAccountUid!==uid)return null;
  return {uid,schoolId:root.dataset.platformAdmin==="true"?"":(schoolOverride??root.dataset.verifiedSchoolId??"")};
}
function clearAnnouncementFeed(){announcementEpoch++;announcementKey="";announcementFeeds=[];announcementLoading=false;announcementFetched=0;state.errors.delete("Announcements");}
function liveAnnouncementItems(){
  const context=announcementContext();
  if(!context||announcementKey!==context.uid+"|"+context.schoolId)return [];
  return announcementFeeds.flatMap(feed=>announcementNotificationRows(feed.data,{scope:feed.scope,schoolId:context.schoolId,receivedAt:feed.receivedAt}));
}
async function refreshAnnouncements({force=false}={}){
  const context=announcementContext(),key=context?context.uid+"|"+context.schoolId:"";
  if(key!==announcementKey){clearAnnouncementFeed();announcementKey=key;render();}
  if(!key||announcementLoading||document.hidden||!navigator.onLine)return;
  if(!force&&Date.now()-announcementFetched<300000)return;
  const turn=++announcementEpoch;announcementLoading=true;
  try{
    const requests=[{scope:"platform",promise:platformAnnouncementApi({action:"notifications"})}];
    if(context.schoolId)requests.push({scope:"school",promise:announcementApi({schoolId:context.schoolId,action:"notifications"})});
    const result=await Promise.allSettled(requests.map(item=>item.promise));
    const current=announcementContext();
    if(turn!==announcementEpoch||current?.uid!==context.uid||current?.schoolId!==context.schoolId)return;
    announcementFetched=Date.now();
    announcementFeeds=result.flatMap((item,i)=>item.status==="fulfilled"?[{scope:requests[i].scope,data:item.value.data,receivedAt:announcementFetched}]:[]);
    if(result.some(item=>item.status==="rejected"))state.errors.add("Announcements");else state.errors.delete("Announcements");
    render();
  }catch{if(turn===announcementEpoch){announcementFeeds=[];announcementFetched=Date.now();state.errors.add("Announcements");render();}}
  finally{if(turn===announcementEpoch)announcementLoading=false;}
}
function collectionItems(){
  const rows=state.user?[...(state.releases||[])]:[],stored=new Set();
  for(const n of state.notifications){
    if(!n.title || !visibleForRole(n))continue;
    if(n.sourceId)stored.add(n.sourceId);
    rows.push({...n,key:"saved:"+n.id,at:timeOf(n.createdAt),target:savedNotificationTarget(n),saved:true});
  }
  for(const issue of state.issues){
    if(stored.has(issue.id) || !visibleForRole({
      type:"issue",reportCategory:issue.category,reportAudience:issue.audience
    }))continue;
    rows.push({key:"issue:"+issue.id,type:"issue",title:"Report: "+(issue.title||"Untitled"),
      body:(issue.status||"Open")+" · "+(issue.category||"Bug"),
      at:timeOf(issue.createdAt),target:"issues.html?issue="+encodeURIComponent(issue.id),saved:false,
      reportCategory:issue.category||"Bug",reportAudience:issue.audience||"admin"});
  }
  for(const alert of state.gradingAlerts){
    if(stored.has(alert.id))continue;
    rows.push({key:"grading:"+alert.id,type:"grading",title:"A grading check needs attention",
      body:(alert.repository||"Repository")+" · "+(alert.message||"Check failed"),
      at:timeOf(alert.createdAt),target:previewDestination("grading"),saved:false});
  }
  for(const sub of state.submissions){
    if(stored.has(sub.id))continue;
    rows.push({key:"submission:"+sub.id,type:"submission",title:"Work submitted for review",
      body:(sub.studentName||"Student")+" · "+(sub.assessmentTitle||"Assessment"),
      at:timeOf(sub.submittedAt),target:previewDestination("submission"),saved:false});
  }
  return [...mergeNotificationHistory(rows,state.history.filter(item=>!isInstitutionalKey(item.sourceKey)),state.read).filter(visibleForRole),...liveAnnouncementItems()].sort((a,b)=>Number(b.at||0)-Number(a.at||0)).slice(0,NOTIFICATION_HISTORY_LIMIT);
}
const notificationControls=new WeakMap();
function render(){
  const list=el("av-alert-list"),badge=el("av-alert-count");if(!list||!badge)return;
  renderedAnnouncementKeys=liveAnnouncementItems().map(item=>item.key).join("|");
  const escalation=el("av-alert-platform-escalation");
  if(escalation){const admitted=roleReady&&state.user?.uid===auth.currentUser?.uid&&auth.currentUser?.emailVerified&&platformWorkspaceAdmitted(el("adminerva-nav")?.dataset,auth.currentUser.uid);escalation.hidden=!admitted;if(admitted)escalation.href="platform-governance.html?view=support";else escalation.removeAttribute("href");}
  const items=collectionItems(),count=unreadNotificationCount(items,state.muted,state.read);
  const nativeNote=el("av-native-notification-note"),native=window.adminervaClient;
  if(nativeNote)nativeNote.hidden=!(roleReady&&state.user?.uid&&state.user.uid===auth.currentUser?.uid&&
    ["android","ios"].includes(native?.kind)&&native.protocol===1&&native.accountUid===state.user.uid&&
    ["restricted-pilot","release"].includes(native.channel));
  publishNativeUnreadBadge({native:window.adminervaClient,uid:state.user?.uid,currentUid:auth.currentUser?.uid,count:roleReady?count:0});
  badge.textContent=count>99?"99+":String(count);
  badge.classList.toggle("hidden",count===0);
  el("av-alert-toggle").setAttribute("aria-label",count+" unread notifications");
  document.querySelectorAll("[data-av-notification-filter]").forEach(tab=>tab.setAttribute("aria-pressed",String(tab.dataset.avNotificationFilter===state.filter)));
  const previousFocus=notificationControls.get(document.activeElement),controls=[];
  const restoreFocus=()=>{if(previousFocus&&state.open){const match=controls.find(item=>item.key===previousFocus.key&&item.kind===previousFocus.kind);(match?.element||el("av-alert-search"))?.focus({preventScroll:true});}};
  list.replaceChildren();
  const search=state.search.toLowerCase();
  const visible=items.filter(n=>!state.muted.has(n.type) &&
    (state.filter==="all"||state.filter==="unread"&&unread(n)||state.filter==="issues"&&n.type==="issue"||state.filter==="saved"&&n.pinned) &&
    (!search||(n.title+" "+(n.body||"")).toLowerCase().includes(search)));
  const status=el("av-alert-status"),statusText=state.errors.size?"Some notification sources are unavailable. Available results are shown.":visible.length?visible.length+" notification"+(visible.length===1?"":"s"):"";
  if(status&&status.textContent!==statusText)status.textContent=statusText;
  if(!visible.length){list.append(make("p","p-4 text-sm text-slate-600",state.errors.size?"No available notifications match this view.":"No notifications to display."));restoreFocus();return;}
  const typeLabels={submission:"Submission",grade:"Grade",assessment:"Assessment",grading:"Review",issue:"Report",reclaim:"Attribution",release:"Update",announcement:"Announcement",platform_incident:"Operations"};
  for(const n of visible){
    const wrapper=make("article","av-notification-item border-b border-slate-100 px-3 py-2.5");
    if(unread(n))wrapper.dataset.unread="true";
    const link=make("a","block min-w-0 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500");
    const receipt=captureNotificationRoute(n.target,routeContext());
    if(receipt)link.href=receipt.target;
    else link.setAttribute("aria-disabled","true");
    const heading=make("div","flex gap-2 justify-between items-start min-w-0");
    heading.append(make("strong","text-sm leading-5 text-slate-900 break-words min-w-0",n.title));
    if(unread(n)){
      const dot=make("span","av-notification-unread-dot shrink-0 mt-1.5","");
      dot.setAttribute("aria-label","Unread");dot.title="Unread";heading.append(dot);
    }
    link.append(heading);
    if(n.body)link.append(make("p","text-xs leading-5 text-slate-600 break-words mt-0.5 av-notification-body",n.body));
    link.addEventListener("click",async event=>{
      if(n.type==="platform_incident"&&!platformReminderVisible()){event.preventDefault();render();return;}
      if(n.liveAnnouncement&&!liveAnnouncementItems().some(item=>item.key===n.key)){event.preventDefault();render();void refreshAnnouncements({force:true});return;}
      if(!notificationRouteCurrent(receipt,routeContext())){event.preventDefault();return;}
      const request=++openRequest;
      if(receipt.client==="browser"&&(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)){void markRead(n);return;}
      event.preventDefault();
      void markRead(n);
      if(!n.liveAnnouncement)await Promise.race([remember(n,Boolean(n.pinned)),new Promise(resolve=>setTimeout(resolve,1300))]);
      if(n.liveAnnouncement&&!liveAnnouncementItems().some(item=>item.key===n.key))return;
      if(n.type==="platform_incident"&&!platformReminderVisible())return;
      if(request===openRequest&&notificationRouteCurrent(receipt,routeContext()))window.location.assign(receipt.target);
    });
    const meta=make("div","flex items-center gap-2 mt-1.5 min-w-0");
    meta.append(make("span","av-notification-type",typeLabels[n.type]||"Notice"));
    if(n.at){
      const date=new Date(n.at);
      const label=n.type==="release"&&!n.publishedAt
        ?date.toLocaleDateString(undefined,{timeZone:"Asia/Manila"})
        :date.toLocaleString();
      meta.append(make("time","text-[11px] text-slate-500 truncate min-w-0",label));
    }
    const save=make("button","ml-auto shrink-0 text-[11px] font-semibold text-indigo-700 hover:underline px-1 py-1",
      n.pinned?"Saved":"Save");
    save.classList.add("av-notification-save");save.setAttribute("aria-pressed",String(Boolean(n.pinned)));
    for(const [kind,element] of [["link",link],...(!n.liveAnnouncement?[["save",save]]:[])]){const entry={key:n.key,kind,element};notificationControls.set(element,entry);controls.push(entry);}
    save.type="button";save.title=n.pinned?"Remove from saved notifications":"Save for later";
    save.addEventListener("click",event=>{
      event.preventDefault();event.stopPropagation();
      void remember(n,!n.pinned);
    });
    if(!n.liveAnnouncement)meta.append(save);
    wrapper.append(link,meta);list.append(wrapper);
  }
  restoreFocus();
}
async function remember(item,pinned){
  if(!state.user||item.liveAnnouncement||isInstitutionalKey(item.key))return;
  const record=historyRecord(item,state.user.uid,pinned);
  const withTime={...record,openedAt:Date.now(),lastInteractedAt:Date.now()};
  rememberLocal(withTime);
  state.history=mergeCachedHistory(state.history,withTime);
  render();
  try{
    await setDoc(doc(db,"notification_history",state.user.uid,"items",historyDocId(item.key)),{
      ...record,openedAt:serverTimestamp(),lastInteractedAt:serverTimestamp()
    },{merge:true});
  }catch(error){console.warn("Notification history is saved on this device; cloud sync failed:",error);}
}
function mergeCachedHistory(items,record){
  return [record,...items.filter(x=>x.sourceKey!==record.sourceKey)]
    .slice(0,NOTIFICATION_HISTORY_LIMIT);
}
async function markRead(item){
  if(!unread(item))return;
  state.read.add(item.key);storeRead();render();
  // The user opened this notice even if its optional cloud read-state sync fails.
  // No notification subject, body or link is included in the diagnostic.
  document.dispatchEvent(new CustomEvent("adminerva:notification-opened"));
  if(item.saved&&state.user)try{
    await updateDoc(doc(db,"notifications",state.user.uid,"items",item.id),{readAt:serverTimestamp()});
  }catch(err){console.warn("Read state could not sync",err)}
}
async function markAllRead(){
  const uid=state.user?.uid;if(!uid)return;
  const pending=collectionItems().filter(unread);
  for(const item of pending)state.read.add(item.key);
  storeRead();render();
  await Promise.allSettled(pending.filter(n=>n.saved).map(n=>
    updateDoc(doc(db,"notifications",uid,"items",n.id),{readAt:serverTimestamp()})));
}
async function listen(user){
  const current=++listenEpoch;roleReady=false;schoolOverride=null;announcementContextPending=false;clearAnnouncementFeed();
  state.unsubscribe.forEach(stop=>stop());state.unsubscribe=[];
  state.user=user;state.notifications=[];state.issues=[];state.submissions=[];state.gradingAlerts=[];state.releases=[];state.pushState=null;state.history=user?localHistory():[];
  const active=()=>current===listenEpoch&&state.user?.uid===user?.uid;
  el("av-push-prompt")?.classList.add("hidden");
  state.errors.clear();
  state.read=restoreRead();state.muted=restorePreferences();
  document.querySelectorAll("#av-alert-panel input[data-alert-category]").forEach(input=>{
    input.checked=!state.muted.has(input.dataset.alertCategory);
  });
  render();
  if(!user)return;
  await resolveStaffRole(user);
  if(current!==listenEpoch||state.user?.uid!==user.uid)return;
  roleReady=true;render();
  const settingsLink=el("av-alert-preferences-link");
  if(settingsLink)settingsLink.href=(staffRole(user)?"settings.html":"student-settings.html")+"#notifications";
  void refreshReleases();
  void refreshAnnouncements();
  void refreshPushPrompt();
  state.unsubscribe.push(onSnapshot(query(
    collection(db,"notification_history",user.uid,"items"),
    orderBy("lastInteractedAt","desc"),limit(NOTIFICATION_HISTORY_LIMIT)),
    snap=>{
      if(!active())return;
      const records=snap.docs.map(d=>d.data());
      const merged=new Map(state.history.map(item=>[item.sourceKey,item]));
      for(const item of records)merged.set(item.sourceKey,item);
      state.history=[...merged.values()].slice(0,NOTIFICATION_HISTORY_LIMIT);
      state.errors.delete("History");render();
    },err=>{if(!active())return;console.warn("Notification history unavailable:",err);state.errors.add("History");render();}));
  const error=name=>err=>{
    if(!active())return;
    console.warn(name+" listener unavailable:",err.message);
    state.errors.add(name);render();
  };
  const success=name=>{state.errors.delete(name);render()};
  state.unsubscribe.push(onSnapshot(
    query(collection(db,"notifications",user.uid,"items"),orderBy("createdAt","desc"),limit(60)),
    snap=>{if(!active())return;state.notifications=snap.docs.map(d=>({id:d.id,...d.data()}));success("Notifications")},error("Notifications")));
  const staff=!!staffRole(user);
  // Teachers use their authoritative per-user notification feed. Broad source
  // collection listeners can violate section-scoped Firestore query rules.
  if(isAdmin()){
    state.unsubscribe.push(onSnapshot(
      query(collection(db,"issues"),orderBy("createdAt","desc"),limit(40)),
      snap=>{if(!active())return;state.issues=snap.docs.map(d=>({id:d.id,...d.data()}));success("Issue reports")},
      error("Issue reports")));
  }
  // Student submission/grade/report alerts come only from the authoritative
  // per-user notification feed written by backend triggers.
  if(isAdmin()){
    state.unsubscribe.push(onSnapshot(
      query(collection(db,"grading_alerts"),orderBy("createdAt","desc"),limit(30)),
      snap=>{if(!active())return;state.gradingAlerts=snap.docs.map(d=>({id:d.id,...d.data()}));success("Grading alerts")},
      error("Grading alerts")));
    state.unsubscribe.push(onSnapshot(
      query(collection(db,"student_submissions"),orderBy("submittedAt","desc"),limit(40)),
      snap=>{if(!active())return;state.submissions=snap.docs.map(d=>({id:d.id,...d.data()}));success("Student submissions")},
      error("Student submissions")));
  }
}
async function refreshPushPrompt(){
  const turn=++pushEpoch,uid=state.user?.uid;
  const active=()=>turn===pushEpoch&&state.user?.uid===uid;
  const prompt=el("av-push-prompt"),button=el("av-enable-push-device"),message=el("av-push-prompt-text");
  if(!prompt||!state.user){if(prompt)prompt.classList.add("hidden");return;}
  try{
    const module=await import("./push-notifications.mjs?v=20261201-native-push-guard");
    if(!active())return;
    const [device,prefs]=await Promise.all([module.getDevicePushState(),module.getPushPreferences(uid)]);
    if(!active())return;
    state.pushState={device,prefs};
    const show=prefs.enabled!==false&&device.supported&&device.configured&&device.permission!=="denied"&&!(device.permission==="granted"&&device.registered);
    prompt.classList.toggle("hidden",!show);
    if(!show)return;
    const teaching=Boolean(staffRole(state.user));
    message.textContent=device.permission==="granted"
      ?(teaching?"Device permission is granted. Reconnect this device to receive teaching alerts.":"Device permission is granted. Reconnect this device to receive assessment, submission, grade, and report alerts.")
      :(teaching?"Important teaching alerts can reach this device outside Adminerva. Enable this device once.":"Important student alerts are ON by default. Enable this device once to receive them outside Adminerva.");
    button.textContent=device.permission==="granted"?"Reconnect device":"Enable device notifications";
  }catch{if(active())prompt.classList.add("hidden");}
}
async function refreshReleases(){
  const uid=state.user?.uid;if(!uid)return;
  try{const releases=await loadPublicReleases();if(state.user?.uid!==uid)return;state.releases=releaseNotifications(releases,verifiedRole());render();}
  catch{ }
}
export function mountNotificationCenter(){
  const root=el("adminerva-notifications");if(!root||root.dataset.ready)return;
  root.dataset.ready="true";root.className="relative mr-2";
  const button=make("button","relative min-h-11 min-w-11 rounded-lg border border-slate-600 text-white hover:bg-slate-700 av-nav-icon-button");
  const icon=make("img","av-nav-control-icon");icon.src="assets/ui/bell.svg";icon.width=20;icon.height=20;icon.alt="";icon.setAttribute("aria-hidden","true");button.append(icon);
  button.type="button";button.id="av-alert-toggle";button.setAttribute("aria-expanded","false");
  button.setAttribute("aria-label","Notifications");
  const badge=make("span","hidden absolute -right-1 -top-1 bg-blue-600 text-white text-[10px] rounded-full min-w-5 h-5 flex items-center justify-center","0");
  badge.id="av-alert-count";button.append(badge);root.append(button);
  const panel=make("section","hidden fixed right-2 sm:absolute sm:right-0 top-16 sm:top-12 w-[calc(100vw-16px)] sm:w-[390px] max-w-[95vw] rounded-xl bg-white border border-slate-200 shadow-2xl z-[130] overflow-hidden");
  panel.id="av-alert-panel";panel.setAttribute("aria-label","Notification center");
  button.setAttribute("aria-controls",panel.id);
  const header=make("header","av-alert-header flex justify-between gap-2 items-center px-3 py-2.5 border-b");
  header.append(make("h2","font-bold text-base text-slate-900","Notifications"));
  const headerActions=make("div","av-alert-header-actions flex items-center gap-3");
  const preferencesLink=make("a","text-[11px] text-blue-700 font-semibold hover:underline","Settings");
  preferencesLink.id="av-alert-preferences-link";preferencesLink.href="student-settings.html#notifications";
  const all=make("button","text-[11px] text-blue-700 font-semibold hover:underline","Mark read");
  all.type="button";all.title="Mark all notifications as read";all.addEventListener("click",()=>{void markAllRead()});
  const close=make("button","text-[11px] text-blue-700 font-semibold hover:underline","Close");
  close.type="button";close.setAttribute("aria-label","Close notification center");
  close.addEventListener("click",()=>{state.open=false;panel.classList.add("hidden");button.setAttribute("aria-expanded","false");button.focus({preventScroll:true});});
  headerActions.append(preferencesLink,all,close);header.append(headerActions);panel.append(header);
  const nativeNote=make("p","px-3 py-2 text-xs text-slate-600 border-b","In-app alerts and supported launcher badges are available. Background push notifications are not enabled in this app build.");
  nativeNote.id="av-native-notification-note";nativeNote.hidden=true;panel.append(nativeNote);
  const tabs=make("div","av-notification-tabs flex border-b");
  for(const [filter,label] of [["all","All"],["unread","Unread"],["saved","Saved"],["issues","Reports"]]){
    const tab=make("button","flex-1 min-w-[72px] py-2 text-xs text-slate-700 hover:bg-slate-50 font-semibold",label);
    tab.type="button";tab.dataset.avNotificationFilter=filter;tab.setAttribute("aria-pressed",String(state.filter===filter));tab.addEventListener("click",()=>{state.filter=filter;render()});tabs.append(tab);
  }
  panel.append(tabs);
  const search=make("input","w-full border-0 border-b border-slate-200 bg-white px-3 py-2 text-sm text-slate-900");
  search.id="av-alert-search";search.type="search";search.placeholder="Search notifications";
  search.setAttribute("aria-label","Search notifications");
  search.addEventListener("input",()=>{state.search=search.value.trim();render()});
  panel.append(search);
  const escalation=make("a","av-alert-platform-escalation","Review platform incidents");escalation.id="av-alert-platform-escalation";escalation.hidden=true;
  escalation.addEventListener("click",event=>{if(!roleReady||!auth.currentUser?.emailVerified||state.user?.uid!==auth.currentUser.uid||!platformWorkspaceAdmitted(el("adminerva-nav")?.dataset,auth.currentUser.uid)){event.preventDefault();render();}});
  panel.append(escalation);
  const pushPrompt=make("div","hidden border-b bg-blue-50 px-4 py-3");
  pushPrompt.id="av-push-prompt";
  const pushText=make("p","text-xs text-slate-700","Important student alerts are ON by default.");
  pushText.id="av-push-prompt-text";pushPrompt.append(pushText);
  const pushButton=make("button","mt-2 text-xs font-bold text-blue-700 underline","Enable device notifications");
  pushButton.id="av-enable-push-device";pushButton.type="button";
  pushButton.addEventListener("click",async()=>{
    pushButton.disabled=true;pushButton.textContent="Enabling…";
    try{
      const module=await import("./push-notifications.mjs?v=20261201-native-push-guard");
      await module.enableDevicePush({requestPermission:true});
    }catch(error){pushText.textContent=error.message;}
    finally{pushButton.disabled=false;void refreshPushPrompt();}
  });
  pushPrompt.append(pushButton);panel.append(pushPrompt);
  const list=make("div","av-notification-list");
  const status=make("p","av-alert-status px-3 text-xs text-slate-600");status.id="av-alert-status";status.setAttribute("role","status");status.setAttribute("aria-atomic","true");panel.append(status);
  list.id="av-alert-list";panel.append(list);root.append(panel);
  document.addEventListener("adminerva-menu-open",event=>{if(event.detail!==panel.id){state.open=false;panel.classList.add("hidden");button.setAttribute("aria-expanded","false");}});
  button.addEventListener("click",()=>{const opening=!state.open;document.dispatchEvent(new CustomEvent("adminerva-menu-open",{detail:panel.id}));state.open=opening;panel.classList.toggle("hidden",!state.open);
    button.setAttribute("aria-expanded",String(state.open));if(opening){render();void refreshAnnouncements({force:true});}});
  document.addEventListener("click",e=>{if(state.open&&!root.contains(e.target)){
    state.open=false;panel.classList.add("hidden");button.setAttribute("aria-expanded","false")}});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!e.defaultPrevented&&state.open&&!document.querySelector("dialog[open]")){
    state.open=false;panel.classList.add("hidden");button.setAttribute("aria-expanded","false");button.focus();e.preventDefault()}});
  onAuthStateChanged(auth,listen);
  document.addEventListener("adminerva-notification-preferences",event=>{if(event.detail?.uid===state.user?.uid){state.muted=restorePreferences();render();void refreshPushPrompt();}});
  document.addEventListener("adminerva-push-device",event=>{if(event.detail?.uid===state.user?.uid)void refreshPushPrompt();});
  document.addEventListener("adminerva-push-preferences",event=>{if(event.detail?.uid===state.user?.uid)void refreshPushPrompt();});
  window.addEventListener("storage",event=>{if(event.key===settingsKey()){state.muted=restorePreferences();render();}});
  document.addEventListener("adminerva:role-ready",()=>{schoolOverride=null;announcementContextPending=false;render();void refreshAnnouncements();});
  document.addEventListener("adminerva:school-ready",event=>{if(typeof event.detail?.schoolId==="string"){schoolOverride=event.detail.schoolId;announcementContextPending=false;void refreshAnnouncements();}});
  document.addEventListener("adminerva:context-changed",()=>{++notificationContextEpoch;schoolOverride="";announcementContextPending=true;clearAnnouncementFeed();render();});
  const invalidateRoute=()=>{++notificationContextEpoch;render();};
  document.addEventListener("adminerva:navigation-context-changed",invalidateRoute);
  window.addEventListener("popstate",invalidateRoute);
  window.addEventListener("offline",()=>{clearAnnouncementFeed();render();});
  window.addEventListener("online",()=>void refreshAnnouncements({force:true}));
  window.addEventListener("pageshow",event=>{if(event.persisted){clearAnnouncementFeed();render();void refreshAnnouncements({force:true});}});
  setInterval(()=>{void refreshReleases();void refreshAnnouncements();},5*60*1000);
  setInterval(()=>{if(renderedAnnouncementKeys!==liveAnnouncementItems().map(item=>item.key).join("|"))render();},15000);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){void refreshReleases();void refreshAnnouncements({force:true});}});
  if(["android","ios"].includes(window.adminervaClient?.kind)&&typeof window.adminervaClient?.setNotificationBadge==="function"){
    const projectBadge=()=>{
      if(document.visibilityState!=="visible"||!roleReady)return;
      publishNativeUnreadBadge({native:window.adminervaClient,uid:state.user?.uid,currentUid:auth.currentUser?.uid,count:unreadNotificationCount(collectionItems(),state.muted,state.read)});
    };
    window.addEventListener("adminerva-native-workspace-visible",projectBadge);
    window.addEventListener("adminerva-native-workspace-foreground",projectBadge);
    document.addEventListener("visibilitychange",projectBadge);
    if(window.adminervaClient.kind==="android")setInterval(projectBadge,60000);
  }
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")void refreshReleases();});
}
