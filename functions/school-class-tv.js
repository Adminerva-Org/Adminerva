"use strict";

const {createHash} = require("node:crypto");
const {activeRoles, TenantAccessError, verifiedUid} = require("./tenant-access.js");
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
  let adviser = false, officer = false;
  const isAdviser = (row, teacherUid) => sameScope(row, scope) && row.status === "active" &&
    row.teacherUid === teacherUid && Number.isSafeInteger(row.revision) && row.revision > 0;
  if (roles.includes("teacher")) {
    adviser = isAdviser(await read(prefix + "section_advisers/" + canonicalKey(yearId, sectionId, uid)), uid);
  }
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
        const enrollmentMode = school.compatibilityMode === "v4_only" &&
          (school.provisioningMode || "standard") === "standard" ? "canonical" : "compatibility";
        const roster = await resolveRoster({db, tx, schoolId, yearId, sectionId, enrollmentMode});
        officer = Array.isArray(roster) && roster.some(row => row.personId === grant.personId);
      }
    }
  }
  if (!schoolAdmin && !adviser && !officer) throw disabled();
  return {schoolAdmin, adviser, officer};
}

function createSchoolClassTvService({
  db, resolveRoster, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES, now = Date.now
}) {
  return async request => {
    const input = request?.data;
    if (!input || input.action !== "access") throw new TenantAccessError("invalid-argument", "Choose a supported Class TV action.");
    const scope = pilotScopes(configuredPilot()).find(entry => sameScope(input, entry));
    if (!scope) throw disabled();
    const uid = verifiedUid(request);
    if (!matchesId(uid)) throw disabled();
    const permissions = await db.runTransaction(tx =>
      loadClassTvContext({db, tx, scope, uid, now: now(), resolveRoster})
    );
    return {...scope, permissions};
  };
}

module.exports = {createSchoolClassTvService};
