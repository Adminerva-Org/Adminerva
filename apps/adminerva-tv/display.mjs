import {configureDisplayPwa, checkDisplayOrigin, checkDisplayRelease, shouldApplyDisplayUpdate, currentReloadGuard} from "./pwa.mjs";
import {accessCodeInput, receivedFeed, fetchClassroomPoster, classroomTimetable, classroomScheduleStatus, lobbyPage, lobbyHeadline, isInformationChannel, INFORMATION_CHANNEL_LABELS} from "./protocol.mjs";

const byId = id => document.getElementById(id);
const form = byId("pair"), board = byId("board"), lobbyBoard=byId("lobby-board"), status = byId("status");
const hasVisibleFeed=()=>!board.hidden||!lobbyBoard.hidden;
const start = form.querySelector("button"), disconnect = byId("disconnect"), fullscreen = byId("fullscreen");
let connected = false, requestVersion = 0, pending = null;
let refreshTimer = 0, expiryTimer = 0, expiresAt = null, timeZone = "";
let lastVerified = null, retryAt = null, consecutiveFailures = 0;
const connectionDetail = byId("connection-detail");
function renderConnectionDetail() {
  const age = lastVerified === null ? null : Math.max(0, Math.floor((performance.now()-lastVerified)/1000));
  const parts = [];
  if (age !== null) parts.push("Last verified feed: " + age + "s ago");
  if (retryAt !== null && connected && navigator.onLine !== false && !document.hidden)
    parts.push("Retry in " + Math.max(0,Math.ceil((retryAt-performance.now())/1000)) + "s");
  connectionDetail.textContent = parts.join(" · ");
  connectionDetail.hidden = parts.length === 0;
}
function feedFailureDelay() {
  consecutiveFailures = Math.min(3, consecutiveFailures+1);
  return Math.min(30000,10000 * 2 ** (consecutiveFailures-1));
}
let schoolTimeAnchor = null, timetable = {state:"unavailable",rows:[]};
let lobbyNotices=[],lobbySettings=null,lobbyPageIndex=-1,lobbyHeadlineHeld=null,lobbyHeadlinePaused=false;
let ready = false;
let availableUpdate = null, updateCheck = false, deferredUntil = 0, reloading = false;
const currentRelease = document.querySelector('meta[name="adminerva-tv-release"]')?.content;
let announcements=[], announcementSignature="", tickerAnimation=null, announcementPaused=matchMedia("(prefers-reduced-motion: reduce)").matches;
let schoolNotices=[],schoolNoticeState="unavailable",schoolNoticeIndex=-1;
let dockTimer=0;
function revealDock(){
  delete document.body.dataset.dockIdle;
  clearTimeout(dockTimer);
  if(document.fullscreenElement&&!board.hidden)dockTimer=setTimeout(()=>{
    if(document.fullscreenElement&&!board.hidden&&!document.querySelector(".action-dock :focus-visible")&&!actionDialog.open)
      document.body.dataset.dockIdle="true";
  },7000);
}
for(const event of ["pointermove","pointerdown","keydown","focusin"])document.addEventListener(event,revealDock,{passive:true});
document.addEventListener("fullscreenchange",revealDock);
const DISCONNECT_PENDING = "adminerva-tv:disconnect-pending";
let releasePending = false;
let attendance = {state:"unavailable"}, prayers = {}, actionMode = null, picked = null, pickedNumbers = new Set();
const actionDialog=byId("class-action");
const readingSize=byId("display-size");
function setLargeText(enabled) {
  if (enabled) board.dataset.reading="large";
  else delete board.dataset.reading;
  readingSize.setAttribute("aria-pressed",String(enabled));
}
readingSize.addEventListener("click",()=>{
  if (board.hidden || !connected) return;
  setLargeText(board.dataset.reading!=="large");
  // Recompute the ticker for its new font measurements.
  renderAnnouncement(true);
});
const layoutButton=byId("display-layout"), bulletinButton=byId("display-bulletin"), effectsButton=byId("display-effects");
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
const finePointer=matchMedia("(pointer: fine)");
const trail=new Set();
let lastTrail=0, lastAppearance=null;
function clearTrail(){
  for(const dot of trail){dot.getAnimations().forEach(a=>a.cancel());dot.remove();}
  trail.clear();
}
function setClassroomLayout(layout){
  if(["timetable","bulletin"].includes(layout))board.dataset.layout=layout;else delete board.dataset.layout;
  layoutButton.setAttribute("aria-pressed",String(layout==="timetable"));
  bulletinButton.setAttribute("aria-pressed",String(layout==="bulletin"));
}
function setEffects(enabled){
  const active=enabled&&!reducedMotion.matches;
  if(active)board.dataset.effects="on";else {delete board.dataset.effects;clearTrail();}
  effectsButton.setAttribute("aria-pressed",String(active));
  effectsButton.disabled=reducedMotion.matches;
  effectsButton.title=reducedMotion.matches?"Disabled by your reduced-motion preference":"Optional classroom decoration";
}
setEffects(false);
// Apply school defaults on a fresh verified session or when the actual saved
// preference changes. Ordinary polling must not undo a local override.
function applyAppearance(feed){
  const next={theme:feed.classroomTheme,layout:feed.classroomLayout,effects:feed.classroomEffects,readingSize:feed.classroomReadingSize};
  const hideAttendance=feed.classroomShowAttendance===false;
  board.querySelector(".attendance-panel").hidden=hideAttendance;
  byId("recitation").hidden=hideAttendance;
  if(hideAttendance&&actionMode==="recitation")clearAction();
  if(!lastAppearance||lastAppearance.theme!==next.theme)document.body.dataset.classroomTheme=next.theme;
  if(!lastAppearance||lastAppearance.layout!==next.layout)setClassroomLayout(next.layout);
  if(!lastAppearance||lastAppearance.effects!==next.effects)setEffects(next.effects);
  if(!lastAppearance||lastAppearance.readingSize!==next.readingSize)setLargeText(next.readingSize==="large");
  lastAppearance=next;
}
reducedMotion.addEventListener("change",()=>setEffects(false));
layoutButton.addEventListener("click",()=>{
  if(board.hidden||!connected)return;
  setClassroomLayout(board.dataset.layout==="timetable"?"standard":"timetable");
  renderAnnouncement(true);
});
bulletinButton.addEventListener("click",()=>{
  if(board.hidden||!connected)return;
  setClassroomLayout(board.dataset.layout==="bulletin"?"standard":"bulletin");
  renderAnnouncement(true);
});
effectsButton.addEventListener("click",()=>{
  if(board.hidden||!connected)return;
  setEffects(board.dataset.effects!=="on");
});
board.addEventListener("pointermove",event=>{
  if(board.hidden||!connected||board.dataset.effects!=="on"||reducedMotion.matches||
    !finePointer.matches||event.pointerType!=="mouse"||document.hidden||actionDialog.open||
    event.target.closest("button,a,input,select,textarea"))return;
  const now=performance.now();
  if(now-lastTrail<70)return;
  lastTrail=now;
  if(trail.size>=6)return;
  const dot=document.createElement("span");
  dot.className="tv-pointer-trail";dot.setAttribute("aria-hidden","true");
  document.body.append(dot);trail.add(dot);
  const at="translate3d("+event.clientX+"px,"+event.clientY+"px,0)";
  const animation=dot.animate([{transform:at+" scale(1)",opacity:.55},{transform:at+" translateY(9px) scale(.25)",opacity:0}],{duration:420,easing:"ease-out"});
  animation.finished.catch(()=>{}).finally(()=>{trail.delete(dot);dot.remove();});
},{passive:true});
document.addEventListener("visibilitychange",()=>{if(document.hidden){board.dataset.motionPaused="true";clearTrail();}else delete board.dataset.motionPaused;});
window.addEventListener("blur",clearTrail);
const attendanceKeys=["present","late","absent","excused","unmarked"];

function rememberRelease(pendingRelease) {
  releasePending = pendingRelease;
  try {
    // One non-sensitive flag, never a locator, PIN, token, or display record.
    if (pendingRelease) localStorage.setItem(DISCONNECT_PENDING, "1");
    else localStorage.removeItem(DISCONNECT_PENDING);
  } catch { /* Still keep the current tab blank and retry its release. */ }
}

function awaitingRelease() {
  if (releasePending) return true;
  try { return localStorage.getItem(DISCONNECT_PENDING) === "1"; }
  catch { return true; } // Without persistence, do not automatically resume on startup.
}

function clearAction() {
  actionMode=null; picked=null; pickedNumbers.clear();
  if (actionDialog.open) actionDialog.close();
  byId("action-title").textContent="";
  byId("action-text").textContent="";
  byId("action-next").hidden=true;
}
function renderAttendance() {
  const labels={official:"Official attendance",provisional:"Officer submission • awaiting adviser confirmation",
    closed:"No instruction today",not_scheduled:"No scheduled attendance today",not_recorded:"Not recorded yet",unavailable:"Attendance unavailable"};
  const counted=["official","provisional"].includes(attendance.state);
  byId("attendance-state").textContent=labels[attendance.state]||labels.unavailable;
  byId("attendance-counts").hidden=!counted;
  for (const key of attendanceKeys) byId("count-"+key).textContent=counted?String(attendance[key]):"—";
}
function pickNumber() {
  if (!attendance.total) return;
  if (pickedNumbers.size>=attendance.total) pickedNumbers.clear();
  const choices=Array.from({length:attendance.total},(_,i)=>i+1).filter(i=>!pickedNumbers.has(i));
  picked=choices[Math.floor(Math.random()*choices.length)];
  pickedNumbers.add(picked);
}
const actionNames={opening:"Opening prayer",closing:"Closing prayer",beforeMeals:"Prayer before meals",afterMeals:"Prayer after meals",lastPeriod:"End-of-day prayer",lordsPrayer:"Lord’s Prayer",hailMary:"Hail Mary",angelus:"Angelus",divineMercy:"3 o’clock prayer"};
const optionalPrayerActions=[["last-period-prayer","lastPeriod"],["lords-prayer","lordsPrayer"],["hail-mary","hailMary"],["angelus","angelus"],["divine-mercy","divineMercy"]];
function renderPrayerActions(){
  for(const [id,mode] of optionalPrayerActions)byId(id).hidden=!prayers[mode];
}
function renderAction() {
  if (!actionMode || !actionDialog.open) return;
  const title=byId("action-title"), text=byId("action-text"), next=byId("action-next");
  next.hidden=true;
  actionDialog.classList.toggle("picker",actionMode==="recitation");
  actionDialog.classList.toggle("school-events",actionMode==="schoolEvents");
  if (actionMode==="schoolEvents") {
    title.textContent="School events & announcements";
    const time=schoolTimeAnchor ? schoolTimeAnchor.server+Math.max(0,performance.now()-schoolTimeAnchor.monotonic) : null;
    const items=time===null?[]:schoolNotices.filter(row=>row.visibleUntil>time);
    text.textContent=schoolNoticeState!=="ready"?"School notices unavailable.":items.length?items.map(item=>[
      item.title,item.event?formatSchoolEvent(item.event):"",item.body
    ].filter(Boolean).join("\n")).join("\n\n"):"No approved school notices.";
  } else if (actionMode==="recitation") {
    title.textContent="Class recitation picker";
    text.textContent=attendance.total && picked ? "Number "+picked+"\nUse your classroom’s assigned numbering." :
      "A recorded attendance total is needed to draw a classroom number.";
    next.hidden=!attendance.total;
  } else {
    const prayer=prayers[actionMode];
    title.textContent=prayer?.title||actionNames[actionMode];
    text.textContent=prayer?.text||"This prayer has not yet been published by the school.";
  }
}
function openAction(mode) {
  if (board.hidden || !connected || (mode==="recitation"&&byId("recitation").hidden)) return;
  actionMode=mode;
  if (mode==="recitation") pickNumber();
  clearTrail();
  if (!actionDialog.open) actionDialog.showModal();
  renderAction();
}
byId("action-close").addEventListener("click",()=>actionDialog.close());
actionDialog.addEventListener("close",()=>{
  if(actionDialog.open) return;
  actionMode=null;
  byId("action-title").textContent="";
  byId("action-text").textContent="";
  byId("action-next").hidden=true;
  revealDock();
});
byId("action-next").addEventListener("click",()=>{if(actionMode==="recitation"&&!board.hidden){pickNumber();renderAction();}});
for (const [id,mode] of [["school-events-action","schoolEvents"],["recitation","recitation"],["opening-prayer","opening"],["closing-prayer","closing"],["before-meals","beforeMeals"],["after-meals","afterMeals"],...optionalPrayerActions]) {
  byId(id).addEventListener("click",()=>openAction(mode));
}

function resetClassroomBranding(){
  const logo=byId("classroom-school-logo");logo.hidden=true;logo.removeAttribute("src");
  byId("platform-emblem").hidden=false;
  const name=byId("classroom-school-name");name.hidden=true;name.textContent="";
}
byId("classroom-school-logo").addEventListener("error",()=>{
  const logo=byId("classroom-school-logo");logo.hidden=true;logo.removeAttribute("src");byId("platform-emblem").hidden=false;
});
function applyClassroomBranding(feed){
  const name=byId("classroom-school-name");name.textContent=feed.schoolName||"";name.hidden=!feed.schoolName;
  const logo=byId("classroom-school-logo");
  if(feed.schoolLogo){const src="data:image/jpeg;base64,"+feed.schoolLogo.base64;if(logo.getAttribute("src")!==src)logo.src=src;logo.hidden=false;byId("platform-emblem").hidden=true;}
  else{logo.hidden=true;logo.removeAttribute("src");byId("platform-emblem").hidden=false;}
}
// Retain identical, still-authorized content only while a fresh request is
// in flight. Never extend its old deadline until the new bytes are verified.
let posterVersion=0,posterController=null,posterTimer=0,posterExpiry=null,posterKey=null;
const descriptorKey=descriptor=>descriptor?JSON.stringify(descriptor):null;
function cancelPosterRequest(){
  posterVersion++;posterController?.abort();posterController=null;
}
function hidePoster(){
  clearTimeout(posterTimer);posterExpiry=null;posterKey=null;
  byId("class-poster").hidden=true;byId("class-poster-image").removeAttribute("src");byId("class-poster-image").alt="";
  byId("class-poster-title").textContent="";
}
function clearPoster(){cancelPosterRequest();hidePoster();}
function expirePoster(){
  if(document.hidden||navigator.onLine===false){clearPoster();return;}
  if(posterExpiry&&(Date.now()>=posterExpiry.wall||performance.now()>=posterExpiry.monotonic))hidePoster();
}
function boundVisiblePoster(remaining){
  clearTimeout(posterTimer);
  if(!(remaining>0)){hidePoster();return;}
  posterExpiry={wall:Date.now()+remaining,monotonic:performance.now()+remaining};
  posterTimer=setTimeout(hidePoster,remaining);
}
async function showPoster(descriptor){
  if(!descriptor||document.hidden||navigator.onLine===false||board.hidden||!expiresAt)return;
  const version=posterVersion,controller=new AbortController();posterController=controller;
  const began=performance.now(),wall=Date.now(),timeout=setTimeout(()=>controller.abort(),8000);
  let accepted=false;
  try{
    const media=await fetchClassroomPoster(descriptor,{signal:controller.signal});
    if(!media||version!==posterVersion||controller.signal.aborted)return;
    const candidate=new Image();candidate.src=media.src;await candidate.decode();
    if(version!==posterVersion||controller.signal.aborted||document.hidden||navigator.onLine===false||board.hidden||!expiresAt||
       candidate.naturalWidth!==descriptor.width||candidate.naturalHeight!==descriptor.height)return;
    const remaining=Math.min(expiresAt.wall-Date.now(),expiresAt.monotonic-performance.now(),
      media.ttlMs-(performance.now()-began),media.ttlMs-(Date.now()-wall));
    if(!(remaining>0))return;
    const image=byId("class-poster-image");
    if(image.getAttribute("src")!==media.src)image.src=media.src;
    image.alt=descriptor.title;
    byId("class-poster-title").textContent=descriptor.title;byId("class-poster").hidden=false;
    posterKey=descriptorKey(descriptor);
    boundVisiblePoster(remaining);accepted=true;
  }catch{/* Optional image unavailable: keep the verified notice text. */}
  finally{
    clearTimeout(timeout);
    if(version===posterVersion){posterController=null;if(!accepted)hidePoster();}
  }
}
function clearBoard(preserveRotation = false, nextPoster = null, preserveLobbyHeadline = false) {
  const keep=preserveRotation&&nextPoster&&posterKey===descriptorKey(nextPoster)&&posterExpiry&&expiresAt&&
    !document.hidden&&navigator.onLine!==false&&Math.min(posterExpiry.wall-Date.now(),posterExpiry.monotonic-performance.now(),
      expiresAt.wall-Date.now(),expiresAt.monotonic-performance.now())>0;
  if(keep)cancelPosterRequest();else clearPoster();
  clearTimeout(expiryTimer);
  expiresAt = null;
  timeZone = "";
  schoolTimeAnchor = null;
  timetable = {state:"unavailable",rows:[]};
  announcements=[];
  if(!preserveRotation){
    resetClassroomBranding();
    tickerAnimation?.cancel();tickerAnimation=null;announcementSignature="";
    byId("announcement-text").textContent="";byId("announcement-copy").textContent="";
    byId("announcement-strip").hidden=true;delete byId("announcement-strip").dataset.static;
    announcementPaused=matchMedia("(prefers-reduced-motion: reduce)").matches;
    schoolNotices=[];schoolNoticeState="unavailable";schoolNoticeIndex=-1;
    byId("school-feature-text").textContent="";byId("school-feature-dates").textContent="";
    clearTimeout(dockTimer);delete document.body.dataset.dockIdle;
  }
  byId("schedule-countdown").textContent = "";
  if (!preserveRotation) {
    clearAction(); board.querySelector(".attendance-panel").hidden=false; byId("recitation").hidden=false; setLargeText(false); setClassroomLayout("standard"); setEffects(false); lastAppearance=null; delete document.body.dataset.classroomTheme; attendance={state:"unavailable"}; prayers={}; renderPrayerActions(); renderAttendance();
  }
  board.hidden = true;
  lobbyBoard.hidden=true;
  lobbyNotices=[];lobbySettings=null;lobbyPageIndex=-1;
  byId("lobby-headlines").hidden=true;byId("lobby-headline").textContent="";byId("lobby-headline-count").textContent="";
  if(!preserveLobbyHeadline){lobbyHeadlineHeld=null;lobbyHeadlinePaused=matchMedia("(prefers-reduced-motion: reduce)").matches;}
  delete lobbyBoard.dataset.theme;delete lobbyBoard.dataset.layout;
  byId("lobby-kind").textContent="";byId("lobby-heading").textContent="Welcome";byId("lobby-page").textContent="";
  const logo=byId("lobby-school-logo");logo.hidden=true;logo.removeAttribute("src");
  byId("lobby-school-name").textContent="";
  byId("lobby-school-short-name").textContent="";
  byId("lobby-school-short-name").hidden=true;
  byId("lobby-items-state").textContent="";
  byId("lobby-items").replaceChildren();
  byId("lobby-queue").hidden=true;
  byId("lobby-queue-current").textContent="";byId("lobby-queue-waiting").textContent="";
  byId("lobby-service").hidden=true;
  for(const id of ["lobby-service-status","lobby-service-hours","lobby-service-instructions"])byId(id).textContent="";
  byId("class-actions").hidden=true;
  byId("school-feature").hidden=true;
  byId("current-event").hidden=true;
  byId("current-event").textContent="";
  byId("display-title").textContent = "Adminerva display";
  byId("school-date").textContent = "";
  byId("schedule").replaceChildren();
  byId("items").replaceChildren();
  byId("reminders").replaceChildren();
}

function reset(message) {
  requestVersion++;
  pending?.abort();
  pending = null;
  clearTimeout(refreshTimer);
  clearBoard();
  connected = false;
  lastVerified = retryAt = null;
  consecutiveFailures = 0;
  renderConnectionDetail();
  byId("pin").value = "";
  start.disabled = false;
  disconnect.hidden = true;
  form.hidden = !ready;
  status.textContent = message;
}

function listRow(list, label, title, body, marker = null) {
  const row = document.createElement("li");
  const heading = document.createElement("b");
  heading.textContent = label;
  if (marker) {
    const badge = document.createElement("span");
    badge.className = "schedule-marker";
    badge.textContent = marker;
    row.dataset.schedule = marker.toLowerCase();
    row.append(badge, document.createTextNode(" "));
  }
  row.append(heading, document.createTextNode(" " + title));
  if (body) {
    const paragraph = document.createElement("p");
    paragraph.textContent = body;
    row.append(paragraph);
  }
  list.append(row);
}

function renderLobbyHeadline(time){
 const strip=byId("lobby-headlines"),pause=byId("lobby-headline-pause");
 const item=!lobbyBoard.hidden&&lobbySettings?lobbyHeadline(lobbyNotices,lobbySettings,time,lobbyHeadlinePaused?lobbyHeadlineHeld:null):null;
 if(!item){strip.hidden=true;byId("lobby-headline").textContent="";byId("lobby-headline-count").textContent="";lobbyHeadlineHeld=null;return;}
 lobbyHeadlineHeld=item;
 byId("lobby-headline").textContent=item.title;
 byId("lobby-headline-count").textContent=item.count>1?(item.index+1)+" / "+item.count:"";
 pause.hidden=item.count<2;pause.textContent=lobbyHeadlinePaused?"Resume":"Pause";
 pause.setAttribute("aria-pressed",String(lobbyHeadlinePaused));
 pause.setAttribute("aria-label",lobbyHeadlinePaused?"Resume school headlines":"Pause school headlines");
 strip.hidden=false;
}
byId("lobby-headline-pause").addEventListener("click",()=>{
 if(lobbyBoard.hidden||!schoolTimeAnchor)return;
 lobbyHeadlinePaused=!lobbyHeadlinePaused;
 renderLobbyHeadline(schoolTimeAnchor.server+Math.max(0,performance.now()-schoolTimeAnchor.monotonic));
});
function renderLobbyPage(time){
  if(lobbyBoard.hidden||!lobbySettings)return;
  const page=lobbyPage(lobbyNotices,lobbySettings,time);
  if(page.page===lobbyPageIndex)return;
  lobbyPageIndex=page.page;
  const list=byId("lobby-items");list.replaceChildren();
  const dateFormat=new Intl.DateTimeFormat(undefined,{timeZone,dateStyle:"medium",timeStyle:"short"});
  for(const item of page.items){
    const eventTime=item.event?"Event · "+dateFormat.format(item.event.startsAt)+" – "+dateFormat.format(item.event.endsAt):"";
    listRow(list,item.title,eventTime,item.body);
  }
  byId("lobby-page").textContent=page.pages>1?(page.page+1)+" / "+page.pages:"";
}
byId("lobby-school-logo").addEventListener("error",event=>{event.currentTarget.hidden=true;event.currentTarget.removeAttribute("src");});
function showLobby(feed){
  clearBoard(false,null,!lobbyBoard.hidden);
  byId("display-title").textContent=feed.label;
  byId("school-date").textContent=feed.date;
  byId("lobby-school-name").textContent=feed.schoolName;
  const logo=byId("lobby-school-logo");
  if(feed.schoolLogo){logo.src="data:image/jpeg;base64,"+feed.schoolLogo.base64;logo.hidden=false;}
  const shortName=byId("lobby-school-short-name");
  shortName.textContent=feed.schoolShortName;
  shortName.hidden=!feed.schoolShortName||feed.schoolShortName===feed.schoolName;
  lobbySettings=feed.presentation;lobbyNotices=feed.items;
  if(feed.queue){
    byId("lobby-queue-current").textContent=feed.queue.current??"—";
    byId("lobby-queue-waiting").textContent=feed.queue.waitingCount+" waiting";
    byId("lobby-queue").hidden=false;
  }
  if(feed.serviceInfo){
    const info=feed.serviceInfo,labels={information_only:"",open:"Reported open",limited:"Reported limited service",closed:"Reported closed"};
    byId("lobby-service-status").textContent=labels[info.status];
    byId("lobby-service-hours").textContent=info.hours?"Hours: "+info.hours:"";
    byId("lobby-service-instructions").textContent=info.instructions;
    byId("lobby-service").hidden=false;
  }
  lobbyBoard.dataset.theme=lobbySettings.theme;lobbyBoard.dataset.layout=lobbySettings.layout;
  byId("lobby-kind").textContent=INFORMATION_CHANNEL_LABELS[feed.channelType];
  byId("lobby-heading").textContent=lobbySettings.welcome;
  byId("lobby-items-state").textContent=feed.itemState!=="ready"?"School announcements are temporarily unavailable.":feed.items.length?"":"No public announcements right now.";
  timeZone=feed.timeZone;
  schoolTimeAnchor={server:feed.displayTimeMs,monotonic:performance.now()};
  expiresAt={wall:Date.now()+feed.ttlMs,monotonic:performance.now()+feed.ttlMs};
  lobbyBoard.hidden=false;
  clock();
  status.textContent="Display connected";
  expiryTimer=setTimeout(expireIfNeeded,feed.ttlMs);
}
function show(feed) {
  if(isInformationChannel(feed))return showLobby(feed);
  clearBoard(!board.hidden,feed.poster);
  byId("display-title").textContent = feed.label;
  applyClassroomBranding(feed);
  byId("school-date").textContent = feed.date;
  timeZone = feed.timeZone;
  schoolTimeAnchor = {server:feed.displayTimeMs,monotonic:performance.now()};
  const schedule = byId("schedule"), items = byId("items"), reminders=byId("reminders");
  if (attendance.total!==feed.attendance.total) {picked=null;pickedNumbers.clear();}
  attendance=feed.attendance; prayers=feed.prayers; renderPrayerActions();
  renderAttendance();
  applyAppearance(feed);
  timetable = classroomTimetable(feed);
  for (const row of timetable.rows) {
    listRow(schedule,row.startTime + "–" + row.endTime,row.subject,"");
  }
  for (const item of feed.items) listRow(item.kind==="reminder"?reminders:items, ({announcement: "Announcement", reminder: "Reminder", event: "Event"})[item.kind],
    item.title, item.body);
  announcements = feed.items.filter(item => item.kind === "announcement");
  schoolNotices=feed.schoolNotices||[];
  schoolNoticeState=feed.schoolNoticeState||"unavailable";
  schoolNoticeIndex=-1;
  byId("schedule-empty").textContent = timetable.rows.length ? "" :
    timetable.state === "closed" ? "No instruction today." : timetable.state === "ready" ? "No official classes listed for today." : "Today’s timetable could not be verified.";
  byId("reminders-empty").textContent=reminders.children.length?"":feed.itemState==="ready"?"No approved class reminders.":"Reminders are temporarily unavailable.";
  byId("items-empty").textContent = items.children.length ? "" :
    feed.itemState === "ready" ? "No approved notices right now." : "Notices are temporarily unavailable.";
  expiresAt = {wall: Date.now() + feed.ttlMs, monotonic: performance.now() + feed.ttlMs};
  board.hidden = false;
  if(posterExpiry)boundVisiblePoster(Math.min(posterExpiry.wall-Date.now(),posterExpiry.monotonic-performance.now(),expiresAt.wall-Date.now(),expiresAt.monotonic-performance.now()));
  if(feed.poster)void showPoster(feed.poster);
  byId("class-actions").hidden=false;
  byId("school-feature").hidden=false;
  byId("current-event").hidden=false;
  if(document.fullscreenElement&&!dockTimer)revealDock();
  renderAction();
  clock();
  status.textContent = "Display connected";
  expiryTimer = setTimeout(expireIfNeeded, feed.ttlMs);
}

function expireIfNeeded() {
  if (!expiresAt) return;
  const remaining = Math.min(expiresAt.wall - Date.now(), expiresAt.monotonic - performance.now());
  if (remaining > 0 && !document.hidden) {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(expireIfNeeded, remaining);
    return;
  }
  clearBoard();
  if (connected) status.textContent = "Waiting for an updated display feed.";
}

async function api(action, data, controller) {
  const timeout = setTimeout(() => controller.abort(), action === "pair" ? 17000 : 8000);
  try {
    const response = await fetch("/api/class-tv/" + action, {
      method: "POST", body: JSON.stringify(data), headers: {"Content-Type": "application/json",
        ...(action==="feed"&&typeof currentRelease==="string"&&/^[a-f0-9]{64}$/.test(currentRelease)?{"X-Adminerva-TV-Loaded-Release":currentRelease}:{})},
      credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      signal: controller.signal
    });
    if ([401, 403].includes(response.status)) return null;
    if(response.status===429)throw new Error("pair-rate-limit");
    if(response.status===409)throw new Error("already-paired");
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
      throw new Error("Display service unavailable");
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function refresh() {
  if (!connected || pending || document.hidden || navigator.onLine === false) return;
  clearTimeout(refreshTimer);
  retryAt = null;
  renderConnectionDetail();
  const version = requestVersion;
  const beganAt = performance.now();
  const controller = new AbortController();
  pending = controller;
  let delay = 10_000;
  try {
    const result = await api("feed", {}, controller);
    if (version !== requestVersion || document.hidden || navigator.onLine === false) return;
    if (result === null) return reset("Enter your display access code.");
    const feed = receivedFeed(result, performance.now() - beganAt);
    if (!feed) {
      clearBoard();
      delay = feedFailureDelay();
      status.textContent = "Waiting for a verified display feed.";
      return;
    }
    lastVerified = performance.now();
    consecutiveFailures = 0;
    show(feed);
    delay = Math.min(15_000, Math.max(7000, Math.floor(feed.ttlMs / 2)));
  } catch {
    if (version !== requestVersion) return;
    clearPoster();expireIfNeeded();
    delay = feedFailureDelay();
    status.textContent = !hasVisibleFeed() ? "Reconnecting. Display content is hidden." : "Reconnecting. Last verified feed shown temporarily.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      if (!document.hidden && navigator.onLine !== false) {
        if (consecutiveFailures) retryAt = performance.now()+delay;
        refreshTimer = setTimeout(refresh, delay);
      }
      renderConnectionDetail();
    }
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!ready || pending || connected || releasePending) return;
  const input = accessCodeInput(byId("pin").value);
  if (!input) {
    status.textContent = "Enter the eight-character access code or your existing 12-digit code.";
    return;
  }
  const version = requestVersion;
  const controller = new AbortController();
  pending = controller;
  start.disabled = true;
  status.textContent = "Connecting to your display…";
  try {
    const reply = await api("pair", input, controller);
    if (version !== requestVersion) return;
    if (reply?.paired !== true) {
      byId("pin").value = "";
      status.textContent = "Could not pair this display. Check the access code or ask your display manager.";
      return;
    }
    byId("pin").value = "";
    connected = true;  // The gateway holds a protected display-only cookie.
    form.hidden = true;
    disconnect.textContent = "Switch channel";
    disconnect.hidden = false;
    status.textContent = "Loading your display…";
    disconnect.focus();
  } catch (error) {
    if(version===requestVersion && error.message==="already-paired"){connected=true;form.hidden=true;disconnect.hidden=false;}
    else if (version === requestVersion) status.textContent = error.message==="pair-rate-limit" ? "Too many pairing attempts. Try again shortly." : "The display service could not connect to the backend. Your access code has not changed.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      start.disabled = false;
      if (connected) void refresh();
    }
  }
});

async function finishDisconnect() {
  if (!ready || (pending && releasePending)) return;
  rememberRelease(true);
  reset("Disconnecting this display…");
  const version = requestVersion;
  const controller = new AbortController();
  pending = controller;
  form.hidden = true;
  try {
    const result = await api("release", {}, controller);
    if (version !== requestVersion) return;
    if (result !== null && result?.released !== true) throw new Error("Disconnect not confirmed");
    rememberRelease(false);
    reset("Disconnected from this channel.");
    if (!document.hidden) byId("pin").focus();
  } catch {
    if (version !== requestVersion) return;
    status.textContent = "Screen cleared. Reconnect to the network and retry disconnect, or ask your display manager to revoke this device.";
  } finally {
    if (version === requestVersion) {
      pending = null;
      disconnect.textContent = "Retry disconnect";
      disconnect.hidden = false;
    }
  }
}
disconnect.addEventListener("click", () => {
  if (connected || releasePending) void finishDisconnect();
});
window.addEventListener("storage", event => {
  if (!ready || event.key !== DISCONNECT_PENDING) return;
  if (event.newValue === "1") {
    // Another tab owns the request. Blank this tab without racing its release.
    reset("This display is disconnecting in another tab.");
    releasePending = true;
    form.hidden = true;
    disconnect.textContent = "Retry disconnect";
    disconnect.hidden = false;
  } else if (releasePending && !pending) {
    releasePending = false;
    reset("Disconnected from this channel.");
  }
});
fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { status.textContent = "Full screen isn’t available on this browser."; }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});
document.addEventListener("visibilitychange", () => {
  expireIfNeeded();
  if (document.hidden) { clearTimeout(refreshTimer); retryAt = null; renderConnectionDetail(); }
  else void refresh();
});
window.addEventListener("offline", () => {
  if (!connected) return;
  // Stop the in-flight refresh from restoring a board after the connection drops.
  requestVersion++;
  pending?.abort();
  pending = null;
  clearTimeout(refreshTimer);
  retryAt = null;
  consecutiveFailures = 0;
  clearBoard();
  renderConnectionDetail();
  status.textContent = "Offline. Display content is hidden.";
});
window.addEventListener("online", () => {
  if (releasePending) void finishDisconnect();
  else void refresh();
  if (ready) void checkForUpdate();
});
window.addEventListener("pagehide", () => reset("This display is disconnected."));

function renderAnnouncement(force=false) {
  const strip=byId("announcement-strip"),pause=byId("announcement-pause"),track=byId("announcement-track");
  const text=announcements.map(item=>item.title+(item.body?" — "+item.body:"")).join("  •  ");
  if(board.hidden||!text){
    tickerAnimation?.cancel();tickerAnimation=null;announcementSignature="";
    byId("announcement-text").textContent="";byId("announcement-copy").textContent="";strip.hidden=true;return;
  }
  strip.hidden=false;
  pause.hidden=false;pause.textContent=announcementPaused?"Resume":"Pause";
  pause.setAttribute("aria-pressed",String(announcementPaused));
  pause.setAttribute("aria-label",announcementPaused?"Resume announcement ticker":"Pause announcement ticker");
  // Respect reduced motion by default; user can explicitly resume motion.
  if(force||text!==announcementSignature||(!tickerAnimation&&strip.dataset.static!=="true")){
    tickerAnimation?.cancel();tickerAnimation=null;announcementSignature=text;
    byId("announcement-text").textContent=text;byId("announcement-copy").textContent=text;
    if(announcementPaused&&matchMedia("(prefers-reduced-motion: reduce)").matches){strip.dataset.static="true";return;}
    delete strip.dataset.static;
    const distance=byId("announcement-text").getBoundingClientRect().width;
    if(distance>0){
      tickerAnimation=track.animate([{transform:"translateX(0px)"},{transform:"translateX(-"+distance+"px)"}],
        {duration:Math.max(1000,distance/65*1000),iterations:Infinity,easing:"linear"});
      if(announcementPaused)tickerAnimation.pause();
    }
  }
}
byId("announcement-pause").addEventListener("click",()=>{
  announcementPaused=!announcementPaused;
  if(announcementPaused)tickerAnimation?.pause();else tickerAnimation?.play();
  renderAnnouncement(!tickerAnimation);
});
window.addEventListener("resize",()=>{if(!board.hidden)renderAnnouncement(true);});
function formatSchoolEvent(event){
  const format=value=>new Intl.DateTimeFormat("en-PH",{timeZone,month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}).format(value);
  return format(event.startsAt)+" – "+format(event.endsAt);
}
function renderSchoolFeature(time){
  const items=schoolNotices.filter(row=>row.visibleUntil>time);
  const index=items.length?Math.floor(time/15000)%items.length:-1;
  if(index===schoolNoticeIndex&&index>=0)return;
  schoolNoticeIndex=index;
  const item=items[index];
  byId("school-feature-text").textContent=item?item.title+" — "+item.body:schoolNoticeState==="ready"?"No approved school notices.":"School notices unavailable.";
  byId("school-feature-dates").textContent=item?.event?formatSchoolEvent(item.event):"";
}
async function checkForUpdate() {
  if (!ready || updateCheck || navigator.onLine === false || reloading) return;
  updateCheck = true;
  try {
    const release = await checkDisplayRelease({location,fetch,current:currentRelease});
    if (!release) return; // Network failures are not an update signal.
    if (!release.available) {
      availableUpdate = null;
      byId("tv-update").hidden = true;
      return;
    }
    if (availableUpdate?.version !== release.version) deferredUntil = 0;
    availableUpdate = release;
    byId("tv-update-message").textContent = release.critical ?
      "Required TV security update. The screen will restart when the current device operation finishes." :
      "Adminerva TV update available. It will reload during a verified break, or you can update now.";
    byId("tv-update-later").hidden = release.critical;
    byId("tv-update").hidden = false;
    maybeApplyUpdate();
  } finally { updateCheck = false; }
}
function maybeApplyUpdate(manual = false) {
  if (!availableUpdate || reloading) return;
  expireIfNeeded();
  const schoolTime = schoolTimeAnchor ?
    schoolTimeAnchor.server + Math.max(0,performance.now() - schoolTimeAnchor.monotonic) : null;
  const schedule = schoolTime === null ? null : classroomScheduleStatus(timetable,schoolTime,timeZone);
  const verifiedGap = !board.hidden && schedule && ["before","gap","finished","empty","closed"].includes(schedule.kind) &&
    (!schedule.countdown || (schedule.countdown.kind === "starts" && schedule.countdown.remainingSeconds >= 120));
  const guard = currentReloadGuard();
  const busy = !!pending || releasePending || actionDialog.open;
  const idle = !connected && !form.hidden && !byId("pin").value;
  byId("tv-update-now").disabled = busy;
  if (!shouldApplyDisplayUpdate({critical:availableUpdate.critical,manual,busy,
    offline:navigator.onLine === false,visible:!document.hidden,
    idle,verifiedGap,deferred:Date.now() < deferredUntil,
    attempted:guard.attempted})) return;
  if (!manual && !guard.record()) return;
  if (manual) guard.record();
  reloading = true;
  clearTimeout(refreshTimer);
  clearBoard();
  status.textContent = "Updating Adminerva TV…";
  location.reload();
}
byId("tv-update-now").addEventListener("click", () => maybeApplyUpdate(true));
byId("tv-update-later").addEventListener("click", () => {
  if (!availableUpdate || availableUpdate.critical) return;
  deferredUntil = Date.now() + 30 * 60 * 1000;
  byId("tv-update").hidden = true;
});
function clock() {
  expireIfNeeded();expirePoster();
  renderConnectionDetail();
  renderAnnouncement();
  maybeApplyUpdate();
  const time = schoolTimeAnchor ?
    schoolTimeAnchor.server + Math.max(0,performance.now() - schoolTimeAnchor.monotonic) : Date.now();
  if(schoolTimeAnchor&&!lobbyBoard.hidden){renderLobbyPage(time);renderLobbyHeadline(time);}
  if (schoolTimeAnchor && !board.hidden) {
    renderSchoolFeature(time);
    const schedule = classroomScheduleStatus(timetable,time,timeZone);
    const {markers,current,next,countdown}=schedule;
    const nextLabel = next.map(row=>row.subject).join(" / ");
    byId("current-event").textContent = ({closed:"No instruction today",unavailable:"Timetable unavailable",empty:"No official classes today",finished:"Scheduled classes finished",overlap:"Overlapping scheduled classes",instruction:current.length?"Now · "+current[0].subject:"",before:"Before classes · Next: "+nextLabel,gap:"Between classes · Next: "+nextLabel})[schedule.kind];
    for (const [index,row] of [...byId("schedule").children].entries()) {
      const marker = markers[index];
      let badge = row.querySelector(".schedule-marker");
      if (!marker) { badge?.remove(); delete row.dataset.schedule; continue; }
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "schedule-marker";
        row.prepend(badge);
      }
      if (badge.textContent !== marker) badge.textContent = marker;
      row.dataset.schedule = marker.toLowerCase();
    }
    const seconds = countdown?.remainingSeconds ?? 0;
    const duration = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
    byId("schedule-countdown").textContent = countdown ?
      (countdown.kind === "ends" ? "Current class ends in " : "Next class starts in ") + duration : "";
  }
  byId("clock").textContent = new Intl.DateTimeFormat("en-PH", {hour: "numeric", minute: "2-digit",
    ...(timeZone ? {timeZone} : {})}).format(time);
}
function resume() {
  disconnect.textContent = "Switch channel";
  if (awaitingRelease()) return void finishDisconnect();
  reset("Checking for a paired display…");
  connected = true;
  form.hidden = true;
  disconnect.hidden = false;
  void refresh();
}
let startupTimer = 0, startupPending = false, startupRejected = false;
async function startDisplay() {
  if (ready || startupPending || startupRejected) return;
  clearTimeout(startupTimer);
  if (navigator.onLine === false) {
    status.textContent = "Offline. Waiting to verify the secure display site.";
    return;
  }
  if (document.hidden) return;
  startupPending = true;
  status.textContent = "Verifying the secure display site…";
  try {
    const proof = await checkDisplayOrigin({location, fetch});
    if (proof === "rejected") {
      startupRejected = true;
      reset("Open Adminerva TV on the school’s dedicated secure display site.");
      return;
    }
    if (proof !== "verified" || navigator.onLine === false) {
      status.textContent = "Display site unavailable. Retrying secure connection…";
      if (!document.hidden && navigator.onLine !== false)
        startupTimer = setTimeout(startDisplay, 10000);
      return;
    }
    ready = true;
    fullscreen.hidden = !document.fullscreenEnabled;
    resume();
    clock();
    setInterval(clock, 1000);
    void configureDisplayPwa({location, navigator, document, fetch});
    void checkForUpdate();
    setInterval(checkForUpdate, 30 * 60 * 1000);
  } finally {
    startupPending = false;
  }
}
window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  if (ready) resume();
  else void startDisplay();
});
window.addEventListener("online", () => { if (!ready) void startDisplay(); });
document.addEventListener("visibilitychange", () => {
  if (!ready && !document.hidden) void startDisplay();
  else if (!ready) clearTimeout(startupTimer);
});
window.addEventListener("pagehide", () => clearTimeout(startupTimer));
void startDisplay();
