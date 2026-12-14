const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const PIN = /^[0-9]{10}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const STATUS = new Set(["ready", "unavailable"]);

export function parseLocator(locator) {
  const parts = typeof locator === "string" ? locator.trim().split("/") : [];
  if (parts.length !== 3 || !parts.every(part => ID.test(part))) return null;
  const [schoolId, sectionId, yearId] = parts;
  return {schoolId, sectionId, yearId};
}

export function pairingInput(locator, pin) {
  const scope = parseLocator(locator);
  return scope && typeof pin === "string" && PIN.test(pin) ? {...scope, pin} : null;
}

export function accessCodeInput(value) {
  if(typeof value!=="string")return null;
  const trimmed=value.trim().toUpperCase();
  if(!/^(?:[0-9]{12}|[0-9]{4}[- ][0-9]{4}[- ][0-9]{4}|[0-9A-HJKMNP-TV-Z]{8}|[0-9A-HJKMNP-TV-Z]{4}[- ][0-9A-HJKMNP-TV-Z]{4})$/.test(trimmed))return null;
  return {code:trimmed.replace(/[- ]/g,"")};
}

// Only legacy classroom feeds from the existing private classroom route may
// omit the discriminator. Explicit unknown or partial types fail closed.
export function isClassroomChannel(value) {
  return Boolean(value && ((!Object.hasOwn(value,"channelType") && !Object.hasOwn(value,"displayMode")) ||
    (value.channelType==="classroom" && value.displayMode==="operational_tv")));
}
export const INFORMATION_CHANNEL_LABELS=Object.freeze({lobby:"School information display",faculty:"Faculty room information",registrar:"Registrar information",finance:"Finance office information",canteen:"Canteen information",library:"Library information",school_store:"School store information",school_admin:"School administration information"});
export function isInformationChannel(value){
 return Boolean(value&&typeof value.channelType==="string"&&Object.hasOwn(INFORMATION_CHANNEL_LABELS,value.channelType)&&value.displayMode==="information_tv");
}
export function isLobbyChannel(value) {
  return Boolean(value && value.channelType==="lobby" && value.displayMode==="information_tv");
}
export function informationScope(value) {
  if(!isInformationChannel(value)||typeof value.schoolId!=="string"||!ID.test(value.schoolId)||
    typeof value.channelId!=="string"||! /^[a-f0-9]{32}$/.test(value.channelId)||
    Object.hasOwn(value,"sectionId")||Object.hasOwn(value,"yearId"))return null;
  return {schoolId:value.schoolId,channelId:value.channelId,channelType:value.channelType,displayMode:"information_tv"};
}
export function lobbyScope(value){return isLobbyChannel(value)?informationScope(value):null;}
const plain = (value, limit) => typeof value === "string" && value.length <= limit;
export function attendanceProjection(value) {
  const keys=["present","late","absent","excused","unmarked"];
  if (!value || !["official","provisional"].includes(value.state)) {
    return {state:["closed","not_scheduled","not_recorded","unavailable"].includes(value?.state)?value.state:"unavailable"};
  }
  if (!Number.isSafeInteger(value.total) || value.total<1 || value.total>220 ||
      keys.some(key=>!Number.isSafeInteger(value[key]) || value[key]<0 || value[key]>value.total) ||
      keys.reduce((sum,key)=>sum+value[key],0)!==value.total ||
      (value.state==="provisional" && value.unmarked!==0)) return {state:"unavailable"};
  return {state:value.state,total:value.total,...Object.fromEntries(keys.map(key=>[key,value[key]]))};
}
export function prayerProjection(value) {
  const result={};
  for (const key of ["opening","closing","lastPeriod","beforeMeals","afterMeals","lordsPrayer","hailMary","angelus","divineMercy"]) {
    const row=value?.[key];
    if (plain(row?.title,100) && row.title.trim() && plain(row.text,5000) && row.text.trim()) result[key]={title:row.title,text:row.text};
  }
  return result;
}
export function lobbyPresentation(value){
 if(value===undefined)return {welcome:"Welcome",theme:"midnight",layout:"board",rotationSeconds:15};
 if(!value||typeof value!=="object"||!plain(value.welcome,100)||!value.welcome.trim()||!["midnight","ocean","forest","burgundy","light"].includes(value.theme)||!["board","spotlight"].includes(value.layout)||!Number.isInteger(value.rotationSeconds)||value.rotationSeconds<10||value.rotationSeconds>60)return null;
 return {welcome:value.welcome,theme:value.theme,layout:value.layout,rotationSeconds:value.rotationSeconds};
}
export function lobbyPage(items,settings,timeMs){
 const size=settings.layout==="spotlight"?1:3;
 const pages=Math.max(1,Math.ceil(items.length/size));
 const page=Math.floor(timeMs/(settings.rotationSeconds*1000))%pages;
 return {items:items.slice(page*size,(page+1)*size),page,pages};
}
// Headlines reuse the validated public-display feed and its channel rotation
// interval. Never admit a second source or extend a notice's expiry.
export function lobbyHeadline(items,settings,timeMs,held=null){
 if(!Array.isArray(items)||!Number.isFinite(timeMs)||!Number.isInteger(settings?.rotationSeconds)||settings.rotationSeconds<10||settings.rotationSeconds>60)return null;
 const active=items.filter(row=>plain(row?.title,100)&&row.title.trim()&&Number.isSafeInteger(row.visibleUntil)&&row.visibleUntil>timeMs);
 if(!active.length)return null;
 const previous=held&&active.find(row=>row.title===held.title&&row.visibleUntil===held.visibleUntil);
 const index=previous?active.indexOf(previous):Math.floor(timeMs/(settings.rotationSeconds*1000))%active.length;
 const row=active[index];return row?{title:row.title,visibleUntil:row.visibleUntil,index,count:active.length}:null;
}
export function publicSchoolLogo(value){
 if(value==null)return null;
 if(typeof value!=="object"||Array.isArray(value)||value.mime!=="image/jpeg"||typeof value.base64!=="string"||value.base64.length>21848||! /^[A-Za-z0-9+/]+={0,2}$/.test(value.base64))return null;
 try{
   const bytes=atob(value.base64);
   if(bytes.length<16||bytes.length>16384||btoa(bytes)!==value.base64||bytes.charCodeAt(0)!==255||bytes.charCodeAt(1)!==216||bytes.charCodeAt(bytes.length-2)!==255||bytes.charCodeAt(bytes.length-1)!==217)return null;
   return {mime:"image/jpeg",base64:value.base64};
 }catch{return null;}
}
export function publicServiceInfo(value,validUntil){
  if(value==null)return null;
  if(typeof value!=="object"||Array.isArray(value)||!plain(value.hours,120)||!plain(value.instructions,180)||
    /[\u0000-\u001f\u007f-\u009f]/.test(value.hours+value.instructions)||
    !["information_only","open","limited","closed"].includes(value.status))return null;
  if(value.status==="information_only"?value.statusUntil!==null||(!value.hours.trim()&&!value.instructions.trim()):
    !Number.isSafeInteger(value.statusUntil)||value.statusUntil<validUntil||value.statusUntil>8640000000000000)return null;
  return {hours:value.hours,instructions:value.instructions,status:value.status,statusUntil:value.statusUntil};
}
export function publicQueueInfo(value,validUntil,channelType){
  if(!["registrar","finance","canteen","library","school_store","school_admin"].includes(channelType)||!value||typeof value!=="object"||
    (value.current!==null&&(typeof value.current!=="string"||!/^Q(?!000)[0-9]{3}$/.test(value.current)))||
    !Number.isSafeInteger(value.waitingCount)||value.waitingCount<0||value.waitingCount>50||
    !Number.isSafeInteger(value.expiresAt)||value.expiresAt<validUntil||value.expiresAt>8640000000000000)return null;
  return {current:value.current,waitingCount:value.waitingCount,expiresAt:value.expiresAt};
}
export function receivedLobbyFeed(reply,elapsedMs){
  if(!isInformationChannel(reply)||!plain(reply.label,100)||!reply.label.trim()||
    !plain(reply.schoolName,160)||!reply.schoolName.trim()||
    (reply.schoolShortName!==undefined&&!plain(reply.schoolShortName,60))||
    !Number.isSafeInteger(reply.serverNow)||reply.serverNow<0||
    !Number.isSafeInteger(reply.validUntil)||reply.validUntil<=reply.serverNow||
    !Number.isFinite(elapsedMs)||elapsedMs<0||!plain(reply.timeZone,80)||
    typeof reply.date!=="string"||! /^\d{4}-\d{2}-\d{2}$/.test(reply.date)||
    !STATUS.has(reply.itemState)||!Array.isArray(reply.items)||reply.items.length>12||(reply.itemState==="unavailable"&&reply.items.length!==0))return null;
  try{new Intl.DateTimeFormat("en",{timeZone:reply.timeZone}).format(reply.serverNow);}catch{return null;}
  const ttlMs=Math.min(30000,reply.validUntil-reply.serverNow)-elapsedMs;
  if(!(ttlMs>0))return null;
  const presentation=lobbyPresentation(reply.presentation);
  if(!presentation)return null;
  const items=[];
  for(const row of reply.items){
    if(!plain(row?.title,100)||!row.title.trim()||!plain(row.body,300)||!row.body.trim()||!Number.isSafeInteger(row.visibleUntil)||row.visibleUntil<reply.validUntil)return null;
    let event=null;
    if(row.event!=null){
      const e=row.event;
      if(!Number.isSafeInteger(e.startsAt)||e.startsAt<=0||!Number.isSafeInteger(e.endsAt)||e.endsAt>8640000000000000||
         e.startsAt>=e.endsAt||e.endsAt-e.startsAt>31*86400000||e.endsAt<row.visibleUntil)return null;
      event={startsAt:e.startsAt,endsAt:e.endsAt};
    }
    items.push({title:row.title,body:row.body,visibleUntil:row.visibleUntil,...(event?{event}:{})});
  }
  // Explicit projection; no private metadata or classroom fields.
  return {channelType:reply.channelType,displayMode:"information_tv",label:reply.label,schoolName:reply.schoolName,schoolShortName:reply.schoolShortName??"",
    timeZone:reply.timeZone,date:reply.date,displayTimeMs:reply.serverNow,ttlMs,itemState:reply.itemState,items,presentation,schoolLogo:publicSchoolLogo(reply.schoolLogo),serviceInfo:publicServiceInfo(reply.serviceInfo,reply.validUntil),queue:publicQueueInfo(reply.queue,reply.validUntil,reply.channelType)};
}
// Optional classroom school-notice projection; malformed metadata fails closed
// for this panel only. The classroom feed itself remains usable.
export function classroomSchoolNotices(reply){
  const rows=reply.schoolNotices;
  if(reply.schoolNoticeState!=="ready"||!Array.isArray(rows)||rows.length>12)return {schoolNoticeState:"unavailable",schoolNotices:[]};
  const items=[];
  for(const row of rows){
    if(!plain(row?.title,100)||!row.title.trim()||!plain(row.body,300)||!row.body.trim()||!Number.isSafeInteger(row.visibleUntil)||row.visibleUntil<reply.validUntil)return {schoolNoticeState:"unavailable",schoolNotices:[]};
    let event=null;
    if(row.event!=null){
      const e=row.event;
      if(!Number.isSafeInteger(e.startsAt)||e.startsAt<=0||!Number.isSafeInteger(e.endsAt)||e.endsAt>8640000000000000||e.startsAt>=e.endsAt||e.endsAt-e.startsAt>31*86400000||e.endsAt<row.visibleUntil)return {schoolNoticeState:"unavailable",schoolNotices:[]};
      event={startsAt:e.startsAt,endsAt:e.endsAt};
    }
    items.push({title:row.title,body:row.body,visibleUntil:row.visibleUntil,...(event?{event}:{})});
  }
  return {schoolNoticeState:"ready",schoolNotices:items};
}
export function classroomPoster(row,validUntil){
  if(!row||typeof row.itemId!=="string"||! /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(row.itemId)||
     !Number.isSafeInteger(row.revision)||row.revision<1||typeof row.assetId!=="string"||! /^[a-f0-9]{64}$/.test(row.assetId)||
     !plain(row.title,100)||!row.title.trim()||!Number.isSafeInteger(row.byteLength)||row.byteLength<4||row.byteLength>128*1024||
     !Number.isSafeInteger(row.width)||row.width<1||row.width>1920||!Number.isSafeInteger(row.height)||row.height<1||row.height>1920||
     row.width*row.height>2073600||!Number.isSafeInteger(row.visibleUntil)||row.visibleUntil<validUntil)return null;
  const {itemId,revision,assetId,title,byteLength,width,height,visibleUntil}=row;
  return {itemId,revision,assetId,title,byteLength,width,height,visibleUntil};
}

// No persistent image storage, arbitrary URL, credential body or unbounded read.
export async function fetchClassroomPoster(poster,{fetch:request=globalThis.fetch,crypto=globalThis.crypto,signal}={}){
  const descriptor=classroomPoster(poster,0);
  if(!descriptor||!crypto?.subtle||signal?.aborted)return null;
  const {itemId,revision,assetId,byteLength}=descriptor;
  const response=await request("/api/class-tv/media",{method:"POST",body:JSON.stringify({itemId,revision,assetId}),
    headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal});
  const ttl=response.headers.get("X-Adminerva-TV-Media-Ttl-Ms");
  if(!response.ok||response.headers.get("content-type")?.toLowerCase()!=="image/jpeg"||
     response.headers.get("X-Adminerva-TV-Media-Digest")!==assetId||response.headers.get("content-length")!==String(byteLength)||
     !/^[0-9]{1,5}$/.test(ttl??"")||Number(ttl)<1||Number(ttl)>30000||!response.body){
    await response.body?.cancel().catch(()=>{});return null;
  }
  const reader=response.body.getReader(),bytes=new Uint8Array(byteLength);let offset=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      if(signal?.aborted||offset+value.length>byteLength){await reader.cancel();return null;}
      bytes.set(value,offset);offset+=value.length;
    }
  }finally{reader.releaseLock();}
  if(offset!==byteLength||signal?.aborted||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)return null;
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),value=>value.toString(16).padStart(2,"0")).join("");
  if(signal?.aborted||digest!==assetId)return null;
  let binary="";for(const value of bytes)binary+=String.fromCharCode(value);
  return {src:"data:image/jpeg;base64,"+btoa(binary),ttlMs:Number(ttl)};
}

export function receivedFeed(reply, elapsedMs) {
  if(isInformationChannel(reply))return receivedLobbyFeed(reply,elapsedMs);
  if (!isClassroomChannel(reply) || !plain(reply.label, 100) || !reply.label.trim() ||
      !Number.isSafeInteger(reply.serverNow) || !Number.isSafeInteger(reply.validUntil) ||
      reply.validUntil <= reply.serverNow || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      !plain(reply.timeZone, 80) || typeof reply.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(reply.date) ||
      !STATUS.has(reply.itemState) || !STATUS.has(reply.scheduleState) ||
      !Array.isArray(reply.items) || !Array.isArray(reply.schedule) ||
      reply.items.length > 20 || reply.schedule.length > 60) return null;
  try {
    new Intl.DateTimeFormat("en", {timeZone: reply.timeZone}).format(reply.serverNow);
  } catch { return null; }
  const ttlMs = Math.min(30_000, reply.validUntil - reply.serverNow) - elapsedMs;
  if (!(ttlMs > 0)) return null;
  const schedule = [];
  for (const row of reply.schedule) {
    if (!row || typeof row.startTime !== "string" || typeof row.endTime !== "string" ||
        !CLOCK.test(row.startTime) || !CLOCK.test(row.endTime) || row.startTime >= row.endTime ||
        !plain(row.subject, 100)) continue;
    schedule.push({startTime: row.startTime, endTime: row.endTime, subject: row.subject});
  }
  const items = [];
  for (const row of reply.items) {
    if (!row || !["announcement", "event", "reminder"].includes(row.kind) ||
        !plain(row.title, 100) || !plain(row.body, 300) ||
        !Number.isSafeInteger(row.visibleUntil) || row.visibleUntil < reply.validUntil) continue;
    items.push({kind: row.kind, title: row.title, body: row.body});
  }
  const poster=reply.itemState==="ready"?classroomPoster(reply.poster,reply.validUntil):null;
  return {channelType:"classroom",displayMode:"operational_tv",...(poster?{poster}:{}),label: reply.label, timeZone: reply.timeZone, date: reply.date, ttlMs,
    displayTimeMs: reply.serverNow,
    schoolName:plain(reply.schoolName,60)?reply.schoolName:"",schoolLogo:publicSchoolLogo(reply.schoolLogo),
    classroomTheme:["midnight","ocean","forest","burgundy"].includes(reply.classroomTheme)?reply.classroomTheme:"midnight",
    classroomLayout:["timetable","bulletin"].includes(reply.classroomLayout)?reply.classroomLayout:"standard",
    classroomEffects:reply.classroomEffects===true,
    classroomReadingSize:reply.classroomReadingSize==="large"?"large":"standard",
    classroomShowAttendance:reply.classroomShowAttendance===undefined||reply.classroomShowAttendance===true,
    scheduleState: reply.scheduleState, itemState: reply.itemState,
    attendance: (reply.classroomShowAttendance===undefined||reply.classroomShowAttendance===true)?attendanceProjection(reply.attendance):{state:reply.attendance?.state==="closed"?"closed":"unavailable"}, prayers:prayerProjection(reply.prayers),
    ...classroomSchoolNotices(reply),
    schedule: reply.scheduleState === "ready" ? schedule : [],
    items: reply.itemState === "ready" ? items : []};
}

// Mark only official rows already validated by receivedFeed. All rows tied
// for the next start receive the marker; no assumption about periods between rows.
function schoolClock(timeMs, timeZone) {
  let minute;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {timeZone,hour:"2-digit",minute:"2-digit",
      second:"2-digit",hourCycle:"h23",numberingSystem:"latn"}).formatToParts(timeMs);
    minute = parts.find(p => p.type === "hour")?.value + ":" + parts.find(p => p.type === "minute")?.value;
    const second = Number(parts.find(p => p.type === "second")?.value);
    return CLOCK.test(minute) && Number.isInteger(second) ? {minute, second} : null;
  } catch { return null; }
}

export function scheduleMarkers(rows, timeMs, timeZone) {
  const clock = schoolClock(timeMs, timeZone);
  if (!clock) return rows.map(() => null);
  const {minute} = clock;
  let next = null;
  for (const row of rows) if (row.startTime > minute && (next === null || row.startTime < next)) next = row.startTime;
  return rows.map(row => row.startTime <= minute && minute < row.endTime ? "Now" :
    row.startTime === next ? "Next" : null);
}

// Use the verified school clock, never a device-local timetable or a guessed bell.
export function scheduleCountdown(rows, timeMs, timeZone) {
  const clock = schoolClock(timeMs, timeZone);
  if (!clock) return null;
  const markers = scheduleMarkers(rows, timeMs, timeZone);
  const active = rows.filter((_, i) => markers[i] === "Now");
  const upcoming = rows.filter((_, i) => markers[i] === "Next");
  // Overlapping periods have no unambiguous current-period end.
  if (active.length > 1) return null;
  const target = active.length ? active[0].endTime : upcoming[0]?.startTime;
  if (!target || !CLOCK.test(target)) return null;
  const seconds = value => Number(value.slice(0,2))*3600 + Number(value.slice(3))*60;
  const remainingSeconds = seconds(target) - seconds(clock.minute) - clock.second;
  return remainingSeconds > 0 ? {kind: active.length ? "ends" : "starts", remainingSeconds} : null;
}

// Portable display-only timetable model. Attendance "closed" is an explicit
// confirmed non-instruction day, not an inference from missing attendance.
export function classroomTimetable(feed) {
  if (feed.attendance?.state === "closed") return {state:"closed",rows:[]};
  if (feed.scheduleState !== "ready") return {state:"unavailable",rows:[]};
  return {state:"ready",rows:[...feed.schedule].sort((a,b)=>
    a.startTime.localeCompare(b.startTime)||a.endTime.localeCompare(b.endTime)||a.subject.localeCompare(b.subject))};
}

export function classroomScheduleStatus({state,rows},timeMs,timeZone) {
  const none = kind => ({kind,markers:rows.map(()=>null),current:[],next:[],countdown:null});
  if (state === "closed") return none("closed");
  if (state !== "ready" || !schoolClock(timeMs,timeZone)) return none("unavailable");
  if (!rows.length) return none("empty");
  const markers = scheduleMarkers(rows,timeMs,timeZone);
  const current = rows.filter((_,i)=>markers[i]==="Now");
  const next = rows.filter((_,i)=>markers[i]==="Next");
  const kind = current.length > 1 ? "overlap" : current.length === 1 ? "instruction" :
    next.length ? (rows.some(row=>row.endTime <= schoolClock(timeMs,timeZone).minute) ? "gap" : "before") : "finished";
  return {kind,markers,current,next,countdown:scheduleCountdown(rows,timeMs,timeZone)};
}
