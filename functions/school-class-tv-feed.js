"use strict";

const {currentClassTvPublications} = require("./school-class-tv-content.js");
const {prepareClassTvRenewal,mediaDeliveryEnabled} = require("./school-class-tv-display.js");
const {reviewedMediaCatalog}=require("./school-display-media.js");
const {canonicalKey,readClassTvDocuments} = require("./school-class-tv.js");
const {classroomAppearance} = require("./school-class-tv-display-admin.js");
const {brandingProjection}=require("./school-branding.js");
const {dayId, calendarRecord, weeklySchedule, dayExpectation} = require("./school-attendance.js");
const {informationTarget,informationRuntimeAllowed}=require("./school-display-channel-types.js");
const {lobbyFeed,publicDisplayNotices}=require("./school-class-tv-lobby.js");
const {displayProjection, requestedTvScope, sameScope, CLASSROOM_CHANNEL, CANONICAL_SCOPE_MODE} = require("./school-class-tv-policy.js");

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 60;

function safeId(value) {
  return typeof value === "string" && ID.test(value);
}

function localCalendar(now, timeZone) {
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 80) return null;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
      timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }).formatToParts(now).map(({type, value}) => [type, value]));
    const remainingMs = (86400 - (Number(parts.hour) * 3600 + Number(parts.minute) * 60 +
      Number(parts.second))) * 1000 - now % 1000;
    return {day: parts.weekday.toLowerCase(), date: parts.year + "-" + parts.month + "-" + parts.day,
      dayEndsAtMs: now + remainingMs};
  } catch {
    return null;
  }
}

function validCalendarDate(value) {
  if (typeof value !== "string" || !DATE.test(value) || value.startsWith("0000")) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0,10) === value;
}

function termOnDate(row, scope, date) {
  if (row?.schoolId !== scope.schoolId || row.yearId !== scope.yearId || typeof row.status !== "string") return null;
  if (row.status !== "active") return false;
  if (!validCalendarDate(row.startDate) || !validCalendarDate(row.endDate) || row.startDate > row.endDate) return null;
  return row.startDate <= date && date <= row.endDate;
}

async function officialSlots({db, tx, prefix, scope, day, date}) {
  if (day === "sun") return {state: "ready", rows: []};
  const rowsFor=async (group,ids)=>{
    const unique=[...new Set(ids)];
    const rows=unique.length?await readClassTvDocuments(tx,unique.map(id=>db.doc(prefix+group+"/"+id))):[];
    return new Map(unique.map((id,i)=>[id,rows[i]]));
  };
  const schedules = await tx.get(db.collection(prefix + "class_schedules")
    .where("yearId", "==", scope.yearId).where("sectionId", "==", scope.sectionId)
    .where("status", "==", "active").limit(LIMIT + 1));
  if (schedules.size > LIMIT) return {state: "unavailable", rows: []};
  const candidates = schedules.docs.flatMap(doc => {
    const row = doc.data();
    return sameScope(row, scope) && row.status === "active" && safeId(doc.id) && row.offeringId === doc.id &&
      [row.termId, row.subjectId, row.programId].every(safeId) &&
      Array.isArray(row.meetings) && row.meetings.length <= 18 && row.meetings.some(slot => slot?.day === day) ?
      [row] : [];
  });
  const terms = await rowsFor("terms",candidates.map(row=>row.termId));
  const termStates = new Map([...terms].map(([termId,term]) => [termId,termOnDate(term,scope,date)]));
  // A malformed or mismatched term is not evidence that today has no classes.
  // Keep approved notices visible and distinguish unverified from truly empty.
  if ([...termStates.values()].includes(null)) return {state: "unavailable", rows: []};
  const current = candidates.filter(row => termStates.get(row.termId) === true);

  const subjects = await rowsFor("subjects",current.map(row=>row.subjectId));
  const offerings = await rowsFor("course_offerings",current.map(row=>row.offeringId));
  const rows = current.flatMap(schedule => {
    const offering = offerings.get(schedule.offeringId);
    const subject = subjects.get(schedule.subjectId);
    if (!sameScope(offering, scope) || offering.status !== "active" ||
        !["programId", "termId", "subjectId"].every(key => offering[key] === schedule[key]) ||
        subject?.schoolId !== scope.schoolId || subject.status !== "active" ||
        typeof subject.name !== "string" || !subject.name.trim()) return [];
    return schedule.meetings.filter(slot => slot?.day === day).map(slot => ({
      ...scope, status: "published", startTime: slot.startTime, endTime: slot.endTime, subjectName: subject.name
    }));
  });
  return rows.length > LIMIT ? {state: "unavailable", rows: []} : {state: "ready", rows};
}

// This is a projection of saved attendance, never a second attendance store.
function attendanceSummary({scope,date,official,draft,expectation}) {
  const valid = row => sameScope(row,scope) && row.date===date &&
    Number.isSafeInteger(row.revision) && row.revision>0;
  if (official && (!valid(official) || official.status!=="active")) return {state:"unavailable"};
  if (expectation==="closed") return {state:official && (official.dayType??"instruction")==="instruction"?"unavailable":"closed"};
  if (official && ["holiday","suspension"].includes(official.dayType)) return {state:"closed"};
  if (official && (official.dayType??"instruction")!=="instruction") return {state:"unavailable"};
  if (!official && expectation==="not_expected") return {state:"not_scheduled"};
  if (!official && !draft) return {state:"not_recorded"};
  if (!official && (!valid(draft) || draft.status!=="submitted")) return {state:"unavailable"};
  const marks=official?official.entries:draft.marks;
  if (!marks || typeof marks!=="object" || Array.isArray(marks)) return {state:"unavailable"};
  const values=Object.values(marks);
  if (!values.length || values.length>220) return {state:"unavailable"};
  const counts={present:0,late:0,absent:0,excused:0,unmarked:0};
  for (const value of values) {
    const mark=official?value?.status:value;
    if (!Object.hasOwn(counts,mark) || (!official && mark==="unmarked")) return {state:"unavailable"};
    counts[mark]++;
  }
  return {state:official?"official":"provisional",total:values.length,...counts};
}

async function todayAttendance({db,tx,prefix,scope,date}) {
  const id=dayId(scope.yearId,scope.sectionId,date);
  // Snapshot semantics are needed by the canonical calendar helpers.
  const refs=["attendance_days/"+id,"attendance_drafts/"+id,"attendance_calendar/"+date,"configuration/attendance_weekly_schedule"].map(p=>db.doc(prefix+p));
  const snapshots=[];
  if(typeof tx.getAll==="function")snapshots.push(...await tx.getAll(...refs));
  else for(const ref of refs)snapshots.push(await tx.get(ref));
  const [official,draft,calendar,weekly]=snapshots;
  let expectation;
  try {
    expectation=dayExpectation(date,weeklySchedule(weekly,scope.schoolId),calendarRecord(calendar,scope.schoolId,date));
  } catch (error) {
    if (["failed-precondition","invalid-argument"].includes(error?.code)) return {state:"unavailable"};
    throw error;
  }
  return attendanceSummary({scope,date,official:official.data(),draft:draft.data(),expectation});
}

// Optional school-owned published liturgical content. No TV-side editing or
// default religious policy; department authoring is a separate authenticated workflow.
// A legacy published four-slot record remains compatible. Newly introduced
// policy fields or grade/timing variants require a reviewed active revision.
const advancedPrayerKeys=["closingByGradeLevel","lastPeriodByGradeLevel","lastPeriod","lordsPrayer","hailMary","angelus","divineMercy"];
function prayerPolicyWindow(row,schoolId,now){
  if(row?.schoolId!==schoolId||row.status!=="published")return null;
  if(row.policy===undefined&&!advancedPrayerKeys.some(k=>Object.hasOwn(row,k)))return {endsAtMs:Infinity};
  const p=row.policy;
  const nonempty=(v,max)=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
  if(!p||p.state!=="active"||p.schoolId!==schoolId||p.domain!=="classroom_prayers"||
     p.applicability!=="school"||!Number.isSafeInteger(p.version)||p.version<1||p.version!==row.revision||
     !nonempty(p.sourceReference,300)||!nonempty(p.reviewerUid,128)||!nonempty(p.reason,500)||
     !Number.isSafeInteger(p.approvedAtMs)||!Number.isSafeInteger(p.effectiveFromMs)||
     p.approvedAtMs>now||p.effectiveFromMs<p.approvedAtMs||now<p.effectiveFromMs||
     (p.effectiveUntilMs!==null&&(!Number.isSafeInteger(p.effectiveUntilMs)||p.effectiveUntilMs<=now||p.effectiveUntilMs<=p.effectiveFromMs)))return null;
  return {endsAtMs:p.effectiveUntilMs??Infinity};
}
function publishedPrayers(row,schoolId,day,gradeLevel,now=Date.now()) {
  if (!prayerPolicyWindow(row,schoolId,now)) return {};
  const safe = value => {
    if (typeof value?.title!=="string" || !value.title.trim() || value.title.length>100 ||
        typeof value.text!=="string" || !value.text.trim() || value.text.length>5000) return null;
    return {title:value.title,text:value.text};
  };
  // Only the verified section's canonical grade key selects a variant.
  // Explicit grade maps never fall back to a different grade's prayer.
  const grade=typeof gradeLevel==="string" && /^[a-zA-Z0-9_-]{1,30}$/.test(gradeLevel)?gradeLevel:null;
  const gradePrayer=(map,fallback)=>map===undefined?safe(fallback):
    grade&&map&&typeof map==="object"&&Object.hasOwn(map,grade)?safe(map[grade]):null;
  return Object.fromEntries(Object.entries({
    opening:safe(row.openingByWeekday?.[day]),closing:gradePrayer(row.closingByGradeLevel,row.closing),
    lastPeriod:gradePrayer(row.lastPeriodByGradeLevel,row.lastPeriod),
    beforeMeals:safe(row.beforeMeals),afterMeals:safe(row.afterMeals),
    lordsPrayer:safe(row.lordsPrayer),hailMary:safe(row.hailMary),
    angelus:safe(row.angelus),divineMercy:safe(row.divineMercy)
  }).filter(([,value])=>value));
}

function createClassTvFeedService({
  db, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER, lobbyEnabled=()=>false, departmentEnabled=()=>false, queueEnabled=()=>false, mediaEnabled=()=>mediaDeliveryEnabled(), now = Date.now
}) {
  return async (input, releaseObservation) => {
    if(informationTarget(input))return informationRuntimeAllowed(input,lobbyEnabled(),departmentEnabled())&&configuredPilot()===CANONICAL_SCOPE_MODE?
      db.runTransaction(tx=>lobbyFeed({db,tx,input,secret:pairingSecret(),now:now(),queueEnabled:queueEnabled()===true&&departmentEnabled()===true})):null;
    const scope = requestedTvScope(input, configuredPilot());
    const allowedPilot = scope ? [scope] : [];
    if (!scope) return null;
    const prefix = "schools/" + scope.schoolId + "/";
    const scopeId = canonicalKey(scope.yearId, scope.sectionId);
    return db.runTransaction(async tx => {
      const serverNow = now();
      const lease = await prepareClassTvRenewal({db, tx, scope, allowedPilot, input, secret: pairingSecret(), now: serverNow, releaseObservation});
      if (!lease) return null;
      const [sectionRow,profile,brandingRow]=await readClassTvDocuments(tx,[db.doc(prefix+"sections/"+scope.sectionId),db.doc(prefix+"configuration/profile"),db.doc(prefix+"configuration/branding")]);
      const schoolBrand=brandingProjection(brandingRow,scope.schoolId);
      const name=value=>typeof value==="string"?value.replace(/[\u0000-\u001f\u007f-\u009f]/g," ").trim().slice(0,60):"";
      const schoolName=profile?.schoolId===scope.schoolId?(name(profile.shortName)||name(profile.officialName)):"";
      const publications=await tx.get(currentClassTvPublications(db.collection(prefix+"class_tv_publications")
        .where("scopeId","==",scopeId),serverNow).limit(LIMIT+1));
      if (sectionRow?.schoolId !== scope.schoolId || sectionRow.status !== "active" ||
          (sectionRow.yearId && sectionRow.yearId !== scope.yearId)) return null;
      const timeZone = profile?.timezone || "Asia/Manila";
      const local = localCalendar(serverNow, timeZone);
      if (!local) return null;
      const schedule=await officialSlots({db,tx,prefix,scope,day:local.day,date:local.date});
      const attendance=await todayAttendance({db,tx,prefix,scope,date:local.date});
      // Preserve the canonical confirmed closure for timetable semantics, never counts when hidden.
      const publicAttendance=lease.classroomShowAttendance===false?{state:attendance.state==="closed"?"closed":"unavailable"}:attendance;
      const prayerRow=(await tx.get(db.doc(prefix+"configuration/classroom_prayers"))).data();
      const schoolResult=await publicDisplayNotices({db,tx,scope:{schoolId:scope.schoolId,channelType:"classroom"},now:serverNow}).then(items=>({state:"ready",items})).catch(()=>({state:"unavailable",items:[]}));
      const prayerWindow=prayerPolicyWindow(prayerRow,scope.schoolId,serverNow);
      const itemState = publications.size > LIMIT ? "unavailable" : "ready";
      const rows=itemState==="ready"?publications.docs.filter(doc=>{const row=doc.data();return row.scopeId===scopeId&&typeof row.itemId==="string"&&ID.test(row.itemId)&&doc.id===scopeId+"_"+row.itemId;}).map(doc=>doc.data()):[];
      // Keep the original text projection compatible with legacy notice records.
      const textRows=itemState==="ready"?publications.docs.map(doc=>doc.data()).filter(row=>row.scopeId===scopeId):[];
      let mediaCatalog=[];
      if(mediaEnabled()===true&&lease.classroomPosterSeconds!==0&&rows.some(row=>typeof row.mediaAssetId==="string"&&row.visibleFrom<=serverNow&&row.visibleUntil>serverNow)){
        try{mediaCatalog=await reviewedMediaCatalog({db,tx,schoolId:scope.schoolId});}catch{mediaCatalog=[];}
      }
      const projected = displayProjection({scope, pilot: allowedPilot, now: serverNow,
        section: {...scope, status: "active", displayName: sectionRow.name},
        schedule: schedule.rows, publications:textRows, mediaCatalog, mediaRows:rows,posterSeconds:lease.classroomPosterSeconds
      });
      if (!projected) return null;
      lease.apply();
      // Private gateway metadata; never expose it in the browser feed.
      const result={...projected, ...CLASSROOM_CHANNEL, ...classroomAppearance(lease), leaseExpiresAtMs: lease.expiresAtMs, validUntil: Math.min(projected.validUntil, lease.expiresAtMs, local.dayEndsAtMs,prayerWindow?.endsAtMs??Infinity,...schoolResult.items.map(item=>item.visibleUntil)),
        serverNow, timeZone, date: local.date, scheduleState: schedule.state, itemState, attendance:publicAttendance,
        schoolNoticeState:schoolResult.state,schoolNotices:schoolResult.items,
        prayers:publishedPrayers(prayerRow,scope.schoolId,local.day,sectionRow.gradeLevel,serverNow)};
      if(schoolName)result.schoolName=schoolName;
      // Optional branding must not push an otherwise usable feed over the gateway limit.
      if(schoolBrand?.logo&&Buffer.byteLength(JSON.stringify({...result,schoolLogo:schoolBrand.logo}),"utf8")<=90*1024)result.schoolLogo=schoolBrand.logo;
      return result;
    });
  };
}

module.exports = {createClassTvFeedService, attendanceSummary, publishedPrayers};
