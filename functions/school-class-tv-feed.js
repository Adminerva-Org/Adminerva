"use strict";

const {currentClassTvPublications} = require("./school-class-tv-content.js");
const {prepareClassTvRenewal} = require("./school-class-tv-display.js");
const {canonicalKey} = require("./school-class-tv.js");
const {classroomAppearance} = require("./school-class-tv-display-admin.js");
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
  const get = async (group, id) => (await tx.get(db.doc(prefix + group + "/" + id))).data();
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
  const unique = async (group, key) => new Map(await Promise.all(
    [...new Set(candidates.map(row => row[key]))].map(async id => [id, await get(group, id)])
  ));
  const terms = await unique("terms", "termId");
  const termStates = new Map([...terms].map(([termId,term]) => [termId,termOnDate(term,scope,date)]));
  // A malformed or mismatched term is not evidence that today has no classes.
  // Keep approved notices visible and distinguish unverified from truly empty.
  if ([...termStates.values()].includes(null)) return {state: "unavailable", rows: []};
  const current = candidates.filter(row => termStates.get(row.termId) === true);

  const subjects = new Map(await Promise.all([...new Set(current.map(row => row.subjectId))]
    .map(async id => [id, await get("subjects", id)])));
  const rows = (await Promise.all(current.map(async schedule => {
    const offering = await get("course_offerings", schedule.offeringId);
    const subject = subjects.get(schedule.subjectId);
    if (!sameScope(offering, scope) || offering.status !== "active" ||
        !["programId", "termId", "subjectId"].every(key => offering[key] === schedule[key]) ||
        subject?.schoolId !== scope.schoolId || subject.status !== "active" ||
        typeof subject.name !== "string" || !subject.name.trim()) return [];
    return schedule.meetings.filter(slot => slot?.day === day).map(slot => ({
      ...scope, status: "published", startTime: slot.startTime, endTime: slot.endTime, subjectName: subject.name
    }));
  }))).flat();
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
  const [official,draft,calendar,weekly]=await Promise.all([
    tx.get(db.doc(prefix+"attendance_days/"+id)),
    tx.get(db.doc(prefix+"attendance_drafts/"+id)),
    tx.get(db.doc(prefix+"attendance_calendar/"+date)),
    tx.get(db.doc(prefix+"configuration/attendance_weekly_schedule"))
  ]);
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
function publishedPrayers(row,schoolId,day,gradeLevel) {
  if (row?.schoolId!==schoolId || row.status!=="published") return {};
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
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER, lobbyEnabled=()=>false, departmentEnabled=()=>false, queueEnabled=()=>false, now = Date.now
}) {
  return async input => {
    if(informationTarget(input))return informationRuntimeAllowed(input,lobbyEnabled(),departmentEnabled())&&configuredPilot()===CANONICAL_SCOPE_MODE?
      db.runTransaction(tx=>lobbyFeed({db,tx,input,secret:pairingSecret(),now:now(),queueEnabled:queueEnabled()===true&&departmentEnabled()===true})):null;
    const scope = requestedTvScope(input, configuredPilot());
    const allowedPilot = scope ? [scope] : [];
    if (!scope) return null;
    const prefix = "schools/" + scope.schoolId + "/";
    const scopeId = canonicalKey(scope.yearId, scope.sectionId);
    return db.runTransaction(async tx => {
      const serverNow = now();
      const lease = await prepareClassTvRenewal({db, tx, scope, allowedPilot, input, secret: pairingSecret(), now: serverNow});
      if (!lease) return null;
      const [section, profile, publications] = await Promise.all([
        tx.get(db.doc(prefix + "sections/" + scope.sectionId)),
        tx.get(db.doc(prefix + "configuration/profile")),
        tx.get(currentClassTvPublications(db.collection(prefix + "class_tv_publications")
          .where("scopeId", "==", scopeId),serverNow).limit(LIMIT + 1))
      ]);
      const sectionRow = section.data();
      if (sectionRow?.schoolId !== scope.schoolId || sectionRow.status !== "active" ||
          (sectionRow.yearId && sectionRow.yearId !== scope.yearId)) return null;
      const timeZone = profile.data()?.timezone || "Asia/Manila";
      const local = localCalendar(serverNow, timeZone);
      if (!local) return null;
      const [schedule, attendance, prayerDoc, schoolResult] = await Promise.all([
        officialSlots({db, tx, prefix, scope, day: local.day, date: local.date}),
        todayAttendance({db,tx,prefix,scope,date:local.date}),
        tx.get(db.doc(prefix+"configuration/classroom_prayers")),
        publicDisplayNotices({db,tx,scope:{schoolId:scope.schoolId,channelType:"classroom"},now:serverNow}).then(items=>({state:"ready",items})).catch(()=>({state:"unavailable",items:[]}))
      ]);
      const itemState = publications.size > LIMIT ? "unavailable" : "ready";
      const projected = displayProjection({scope, pilot: allowedPilot, now: serverNow,
        section: {...scope, status: "active", displayName: sectionRow.name},
        schedule: schedule.rows, publications: itemState === "ready" ?
          publications.docs.map(doc => doc.data()).filter(row => row.scopeId === scopeId) : []
      });
      if (!projected) return null;
      lease.apply();
      // Private gateway metadata; never expose it in the browser feed.
      return {...projected, ...CLASSROOM_CHANNEL, ...classroomAppearance(lease), leaseExpiresAtMs: lease.expiresAtMs, validUntil: Math.min(projected.validUntil, lease.expiresAtMs, local.dayEndsAtMs,...schoolResult.items.map(item=>item.visibleUntil)),
        serverNow, timeZone, date: local.date, scheduleState: schedule.state, itemState, attendance,
        schoolNoticeState:schoolResult.state,schoolNotices:schoolResult.items,
        prayers:publishedPrayers(prayerDoc.data(),scope.schoolId,local.day,sectionRow.gradeLevel)};
    });
  };
}

module.exports = {createClassTvFeedService, attendanceSummary, publishedPrayers};
