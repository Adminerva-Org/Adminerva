"use strict";

const {createHash} = require("node:crypto");
const {activeRoles, TenantAccessError, verifiedUid} = require("./tenant-access.js");
const {changeClassTvContent, listClassTvContent} = require("./school-class-tv-content.js");
const {pilotScopes, sameScope} = require("./school-class-tv-policy.js");

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const disabled = () => new TenantAccessError("permission-denied", "Class TV is not available for this account or section.");

function canonicalKey(...values) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function schoolDate(milliseconds, timezone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(milliseconds).map(({type, value}) => [type, value]));
    return parts.year + "-" + parts.month + "-" + parts.day;
  } catch {
    return "";
  }
}

function matchesId(value) {
  return typeof value === "string" && ID.test(value);
}

async function loadClassTvContext({db, tx, scope, uid, now, resolveRoster}) {
  const {schoolId, yearId, sectionId} = scope;
  const prefix = "schools/" + schoolId + "/";
  const read = async path => (await tx.get(db.doc(path))).data();
  const [school, year, section, member, profile] = await Promise.all([
    read("platform_schools/" + schoolId),
    read(prefix + "academic_years/" + yearId),
    read(prefix + "sections/" + sectionId),
    read(prefix + "memberships/" + uid),
    read(prefix + "configuration/profile")
  ]);
  const today = schoolDate(now, profile?.timezone || "Asia/Manila");
  const roles = member?.schoolId === schoolId ? activeRoles(member) : [];
  if (!["active", "pilot"].includes(school?.state) ||
      year?.schoolId !== schoolId || year?.status !== "active" ||
      !DATE.test(today) || typeof year.startDate !== "string" || typeof year.endDate !== "string" ||
      !DATE.test(year.startDate) || !DATE.test(year.endDate) || today < year.startDate || today > year.endDate ||
      section?.schoolId !== schoolId || section?.status !== "active" ||
      (section.yearId && section.yearId !== yearId) || roles.length === 0) throw disabled();

  const schoolAdmin = roles.includes("school_admin");
  let adviserRevision = null, officer = false;
  const isAdviser = (row, teacherUid) => sameScope(row, scope) && row.status === "active" &&
    row.teacherUid === teacherUid && Number.isSafeInteger(row.revision) && row.revision > 0;
  if (roles.includes("teacher")) {
    const ownAppointment = await read(prefix + "section_advisers/" + canonicalKey(yearId, sectionId, uid));
    if (isAdviser(ownAppointment, uid)) adviserRevision = ownAppointment.revision;
  }
  const enrollmentMode = school.compatibilityMode === "v4_only" &&
    (school.provisioningMode || "standard") === "standard" ? "canonical" : "compatibility";
  // This is a distinct TV grant, not an attendance-officer appointment.
  if (roles.includes("student")) {
    const grant = await read(prefix + "class_tv_officers/" + canonicalKey(yearId, sectionId, uid));
    if (sameScope(grant, scope) && grant.status === "active" && grant.studentUid === uid &&
        grant.permission === "class_tv_content" && matchesId(grant.adviserUid) && matchesId(grant.personId)) {
      const [appointment, person, appointingMember] = await Promise.all([
        read(prefix + "section_advisers/" + canonicalKey(yearId, sectionId, grant.adviserUid)),
        read(prefix + "people/" + grant.personId),
        read(prefix + "memberships/" + grant.adviserUid)
      ]);
      if (isAdviser(appointment, grant.adviserUid) && appointment.revision === grant.adviserRevision &&
          appointingMember?.schoolId === schoolId && activeRoles(appointingMember).includes("teacher") &&
          person?.schoolId === schoolId && person.kind === "student" && person.status === "active" &&
          person.authUid === uid) {
        const roster = await resolveRoster({db, tx, schoolId, yearId, sectionId, enrollmentMode});
        officer = Array.isArray(roster) && roster.some(row => row.personId === grant.personId);
      }
    }
  }
  const adviser = adviserRevision !== null;
  if (!schoolAdmin && !adviser && !officer) throw disabled();
  return {permissions: {schoolAdmin, adviser, officer}, adviserRevision, enrollmentMode};
}

async function setOfficer({db, tx, scope, uid, input, now, context, resolveRoster}) {
  if (!context.permissions.adviser) throw disabled();
  const {studentUid, personId, enabled, expectedRevision} = input;
  if (!matchesId(studentUid) || studentUid === uid || typeof enabled !== "boolean" ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      (enabled && !matchesId(personId))) {
    throw new TenantAccessError("invalid-argument", "Choose a student and the reviewed appointment revision.");
  }
  const {schoolId, yearId, sectionId} = scope;
  const prefix = "schools/" + schoolId + "/";
  const ref = db.doc(prefix + "class_tv_officers/" + canonicalKey(yearId, sectionId, studentUid));
  const previous = (await tx.get(ref)).data();
  if (previous && (!sameScope(previous, scope) || previous.studentUid !== studentUid ||
      previous.permission !== "class_tv_content" || !["active", "ended"].includes(previous.status) ||
      !Number.isSafeInteger(previous.revision) || previous.revision < 1)) {
    throw new TenantAccessError("failed-precondition", "The existing appointment requires review.");
  }
  const revision = previous?.revision ?? 0;
  if (revision !== expectedRevision || revision === Number.MAX_SAFE_INTEGER) {
    throw new TenantAccessError("failed-precondition", "The appointment changed. Reload and review before saving.");
  }
  if (!enabled && (!previous || previous.status === "ended")) {
    return {active: false, revision, changed: false};
  }
  if (enabled) {
    const [member, person] = await Promise.all([
      tx.get(db.doc(prefix + "memberships/" + studentUid)),
      tx.get(db.doc(prefix + "people/" + personId))
    ]).then(snapshots => snapshots.map(snapshot => snapshot.data()));
    if (member?.schoolId !== schoolId || !activeRoles(member).includes("student") ||
        person?.schoolId !== schoolId || person.kind !== "student" ||
        person.status !== "active" || person.authUid !== studentUid) throw disabled();
    const roster = await resolveRoster({db, tx, ...scope, enrollmentMode: context.enrollmentMode});
    if (!Array.isArray(roster) || !roster.some(row => row.personId === personId)) throw disabled();
    if (previous?.status === "active" && previous.personId === personId &&
        previous.adviserUid === uid && previous.adviserRevision === context.adviserRevision) {
      return {active: true, revision, changed: false};
    }
  }
  tx.set(ref, {
    ...scope, studentUid, personId: enabled ? personId : previous.personId,
    permission: "class_tv_content", status: enabled ? "active" : "ended",
    adviserUid: uid, adviserRevision: context.adviserRevision, revision: revision + 1, updatedAtMs: now
  });
  tx.create(db.collection(prefix + "class_tv_audit").doc(), {
    ...scope, action: enabled ? "officer_appointed" : "officer_revoked",
    actorUid: uid, targetUid: studentUid, previousRevision: revision, revision: revision + 1, createdAtMs: now
  });
  return {active: enabled, revision: revision + 1, changed: true};
}

function createSchoolClassTvService({
  db, resolveRoster, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES, now = Date.now
}) {
  return async request => {
    const input = request?.data;
    if (!input || !["access", "officer_set", "content_list", "content_draft", "content_publish", "content_withdraw"].includes(input.action)) throw new TenantAccessError("invalid-argument", "Choose a supported Class TV action.");
    const scope = pilotScopes(configuredPilot()).find(entry => sameScope(input, entry));
    if (!scope) throw disabled();
    const uid = verifiedUid(request);
    if (!matchesId(uid)) throw disabled();
    return db.runTransaction(async tx => {
      const time = now();
      const context = await loadClassTvContext({db, tx, scope, uid, now: time, resolveRoster});
      if (input.action === "access") return {...scope, permissions: context.permissions};
      if (input.action === "officer_set") return setOfficer({db, tx, scope, uid, input, now: time, context, resolveRoster});
      const content = {db, tx, scope, uid, input, now: time, permissions: context.permissions,
        scopeId: canonicalKey(scope.yearId, scope.sectionId)};
      return input.action === "content_list" ? listClassTvContent(content) : changeClassTvContent(content);
    });
  };
}

module.exports = {createSchoolClassTvService};
