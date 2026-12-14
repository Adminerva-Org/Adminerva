"use strict";

const {createHash} = require("node:crypto");
const {activeRoles, TenantAccessError, verifiedUid} = require("./tenant-access.js");
const {changeClassTvContent, listClassTvContent, previewClassTvMedia} = require("./school-class-tv-content.js");
const {mediaPublicationEnabled}=require("./school-display-media.js");
const {manageDisplayConfig} = require("./school-class-tv-display-admin.js");
const {ACTIONS:CHANNEL_ACTIONS,manageDisplayChannels}=require("./school-display-channels.js");
const {FORMATS}=require("./school-class-tv-access-code.js");
const {pilotScopes, sameScope, CANONICAL_SCOPE_MODE, requestedTvScope} = require("./school-class-tv-policy.js");

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DISPLAY_ACTIONS = new Set(["display_settings", "display_rotate_pin", "display_access_code", "display_rotate_code", "display_disable",
  "display_device_list", "display_device_revoke", "display_classroom_theme"]);
const CONTENT_ACTIONS = new Set(["content_list", "content_draft", "content_publish", "content_withdraw", "content_media_preview"]);
const ADMIN_ACTIONS = new Set(["admin_notices", "admin_display_view", "admin_display_disable"]);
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

// One batched SDK read avoids concurrent streams on the same transaction.
// The sequential adapter is used by the lightweight transaction fixtures.
async function readClassTvDocuments(tx, refs) {
  if (typeof tx.getAll === "function") return (await tx.getAll(...refs)).map(snapshot => snapshot.data());
  const rows = [];
  for (const ref of refs) rows.push((await tx.get(ref)).data());
  return rows;
}

// Active academic years may be provisioned before exact dates are entered.
// Honor every configured boundary; malformed dates still fail closed.
function optionalYearBoundary(value) {
  if (value == null) return true;
  if (typeof value !== "string" || !DATE.test(value) || value.startsWith("0000")) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

async function loadActiveClassTvScope({db, tx, scope, now}) {
  const {schoolId, yearId, sectionId} = scope;
  const prefix = "schools/" + schoolId + "/";
  const [school, year, section, profile] = await readClassTvDocuments(tx, [
    db.doc("platform_schools/" + schoolId),
    db.doc(prefix + "academic_years/" + yearId),
    db.doc(prefix + "sections/" + sectionId),
    db.doc(prefix + "configuration/profile")
  ]);
  const today = schoolDate(now, profile?.timezone || "Asia/Manila");
  if (!["active", "pilot"].includes(school?.state) ||
      year?.schoolId !== schoolId || year?.status !== "active" ||
      !DATE.test(today) || !optionalYearBoundary(year.startDate) || !optionalYearBoundary(year.endDate) ||
      (year.startDate != null && today < year.startDate) ||
      (year.endDate != null && today > year.endDate) ||
      section?.schoolId !== schoolId || section?.status !== "active" ||
      (section.yearId && section.yearId !== yearId)) throw disabled();
  const schoolTimeZone=profile?.schoolId===schoolId&&typeof profile.timezone==="string"&&profile.timezone.length<=80&&schoolDate(now,profile.timezone)?profile.timezone:null;
  return {school, section, schoolTimeZone};
}

function isCurrentClassTvAdviser(row, scope, teacherUid) {
  return sameScope(row, scope) && row.status === "active" && row.teacherUid === teacherUid &&
    Number.isSafeInteger(row.revision) && row.revision > 0;
}

async function loadClassTvContext({db, tx, scope, uid, now, resolveRoster}) {
  const {schoolId, yearId, sectionId} = scope;
  const prefix = "schools/" + schoolId + "/";
  const read = async path => (await tx.get(db.doc(path))).data();
  const [{school, section, schoolTimeZone}, member] = await Promise.all([
    loadActiveClassTvScope({db, tx, scope, now}),
    read(prefix + "memberships/" + uid)
  ]);
  const roles = member?.schoolId === schoolId ? activeRoles(member) : [];
  if (roles.length === 0) throw disabled();

  const schoolAdmin = roles.includes("school_admin");
  let adviserRevision = null, officer = false;
  if (roles.includes("teacher")) {
    const ownAppointment = await read(prefix + "section_advisers/" + canonicalKey(yearId, sectionId, uid));
    if (isCurrentClassTvAdviser(ownAppointment, scope, uid)) adviserRevision = ownAppointment.revision;
  }
  const enrollmentMode = school.compatibilityMode === "v4_only" &&
    (school.provisioningMode || "standard") === "standard" ? "canonical" : "compatibility";
  // This is a distinct TV grant, not an attendance-officer appointment.
  if (roles.includes("student")) {
    const key = canonicalKey(yearId, sectionId, uid);
    const grant = await read(prefix + "class_tv_officers/" + key);
    if (validOfficerGrant(grant, scope, key) && grant.status === "active" &&
        grant.studentUid === uid && matchesId(grant.adviserUid)) {
      const [appointment, person, appointingMember] = await Promise.all([
        read(prefix + "section_advisers/" + canonicalKey(yearId, sectionId, grant.adviserUid)),
        read(prefix + "people/" + grant.personId),
        read(prefix + "memberships/" + grant.adviserUid)
      ]);
      if (isCurrentClassTvAdviser(appointment, scope, grant.adviserUid) && appointment.revision === grant.adviserRevision &&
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
  return {permissions: {schoolAdmin, adviser, officer}, adviserRevision, enrollmentMode, sectionName: section.name, schoolTimeZone};
}

function validOfficerGrant(row, scope, appointmentId) {
  return sameScope(row, scope) && matchesId(row.studentUid) && matchesId(row.personId) &&
    row.permission === "class_tv_content" && ["active", "ended"].includes(row.status) &&
    Number.isSafeInteger(row.revision) && row.revision > 0 &&
    appointmentId === canonicalKey(scope.yearId, scope.sectionId, row.studentUid);
}

async function officerDirectory({db, tx, scope, uid, context, resolveRoster}) {
  if (!context.permissions.adviser) throw disabled();
  const prefix = "schools/" + scope.schoolId + "/";
  const [roster, results] = await Promise.all([
    resolveRoster({db, tx, ...scope, enrollmentMode: context.enrollmentMode}),
    tx.get(db.collection(prefix + "class_tv_officers").where("yearId", "==", scope.yearId)
      .where("sectionId", "==", scope.sectionId).limit(221))
  ]);
  if (!Array.isArray(roster) || roster.length > 200 || results.size >= 221) {
    throw new TenantAccessError("resource-exhausted", "The Class TV officer list needs review.");
  }
  const candidates = roster.filter(row => row.accountLinked === true && matchesId(row.personId)).map(row => ({
    personId: row.personId, name: typeof row.name === "string" ? row.name.slice(0, 140) : "Student"
  }));
  const eligible = new Set(candidates.map(row => row.personId));
  const appointments = results.docs.flatMap(doc => {
    const row = doc.data();
    if (!validOfficerGrant(row, scope, doc.id)) return [];
    return [{
      appointmentId: doc.id, personId: row.personId, revision: row.revision,
      active: row.status === "active", currentAdviser: row.adviserUid === uid &&
        row.adviserRevision === context.adviserRevision, onRoster: eligible.has(row.personId)
    }];
  });
  return {candidates, appointments};
}

async function setOfficer({db, tx, scope, uid, input, now, context, resolveRoster}) {
  if (!context.permissions.adviser) throw disabled();
  const {personId, appointmentId, enabled, expectedRevision} = input;
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      (enabled ? !matchesId(personId) : typeof appointmentId !== "string" || !/^[a-f0-9]{64}$/.test(appointmentId))) {
    throw new TenantAccessError("invalid-argument", "Choose a student and the reviewed appointment revision.");
  }
  const {schoolId, yearId, sectionId} = scope;
  const prefix = "schools/" + schoolId + "/";
  let key = appointmentId, studentUid;
  if (enabled) {
    const person = (await tx.get(db.doc(prefix + "people/" + personId))).data();
    if (person?.schoolId !== schoolId || person.kind !== "student" || person.status !== "active" ||
        !matchesId(person.authUid) || person.authUid === uid) throw disabled();
    studentUid = person.authUid;
    const member = (await tx.get(db.doc(prefix + "memberships/" + studentUid))).data();
    if (member?.schoolId !== schoolId || !activeRoles(member).includes("student")) throw disabled();
    key = canonicalKey(yearId, sectionId, studentUid);
  }
  const ref = db.doc(prefix + "class_tv_officers/" + key);
  const previous = (await tx.get(ref)).data();
  if (previous && !validOfficerGrant(previous, scope, key)) {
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
    const roster = await resolveRoster({db, tx, ...scope, enrollmentMode: context.enrollmentMode});
    if (!Array.isArray(roster) || !roster.some(row => row.personId === personId)) throw disabled();
    if (previous?.status === "active" && previous.personId === personId &&
        previous.adviserUid === uid && previous.adviserRevision === context.adviserRevision) {
      return {active: true, revision, changed: false};
    }
  } else {
    studentUid = previous.studentUid;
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

// Discover only existing, server-owned TV grants or enabled display configs.
// No public class directory and no school-wide roster enumeration.
async function discoverCanonicalTvScopes({db, tx, schoolId, uid, role}) {
  if (!matchesId(schoolId) || !requestedTvScope({schoolId, sectionId:"check", yearId:"check"}, CANONICAL_SCOPE_MODE)) return [];
  const prefix = "schools/" + schoolId + "/";
  const member = (await tx.get(db.doc(prefix + "memberships/" + uid))).data();
  const requiredRole = role === "schoolAdmin" ? "school_admin" : "student";
  if (member?.schoolId !== schoolId || !activeRoles(member).includes(requiredRole)) return [];
  const admin = role === "schoolAdmin";
  const query = admin ? db.collection(prefix + "class_tv_display_configs").where("enabled", "==", true) :
    db.collection(prefix + "class_tv_officers").where("studentUid", "==", uid);
  const results = await tx.get(query.limit(201));
  if (results.size > 200) throw new TenantAccessError("resource-exhausted", "The Class TV section list requires review.");
  const scopes = new Map();
  for (const doc of results.docs) {
    const row = doc.data();
    const scope = requestedTvScope(row, CANONICAL_SCOPE_MODE);
    if (!scope || scope.schoolId !== schoolId) continue;
    const key = canonicalKey(scope.yearId, scope.sectionId);
    if (admin ? row.enabled !== true || doc.id !== key || row.scopeId !== key :
      !validOfficerGrant(row, scope, doc.id) || row.status !== "active" || row.studentUid !== uid) continue;
    scopes.set(key, scope);
  }
  return [...scopes.values()];
}

function createSchoolClassTvService({
  db, resolveRoster, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER,
  lobbyEnabled = () => false, departmentEnabled=()=>false,queueEnabled=()=>false,
  issuanceFormat = () => process.env.ADMINERVA_TV_ALPHANUMERIC_CODES_ENABLED==="true"?FORMATS.alphanumeric:FORMATS.numeric, now = Date.now
}) {
  return async request => {
    const input = request?.data;
    if(CHANNEL_ACTIONS.has(input?.action)){
      if(configuredPilot()!==CANONICAL_SCOPE_MODE)throw disabled();
      return manageDisplayChannels({db,request,now:now(),activationEnabled:lobbyEnabled()===true&&issuanceFormat()===FORMATS.alphanumeric,departmentActivationEnabled:departmentEnabled()===true&&issuanceFormat()===FORMATS.alphanumeric,departmentRuntimeAvailable:departmentEnabled()===true,queueEnabled:departmentEnabled()===true&&queueEnabled()===true,
        secret:["activate_display_channel","rotate_display_channel_code","reveal_display_channel_code"].includes(input.action)?pairingSecret():null});
    }
    if (!input || !(["access", "officer_set", "officer_list", "officer_sections", "admin_sections"].includes(input.action) ||
        CONTENT_ACTIONS.has(input.action) || DISPLAY_ACTIONS.has(input.action) || ADMIN_ACTIONS.has(input.action))) throw new TenantAccessError("invalid-argument", "Choose a supported Class TV action.");
    const mode = configuredPilot();
    const canonical = mode === CANONICAL_SCOPE_MODE;
    const pilot = pilotScopes(mode);
    if (input.action === "officer_sections" || input.action === "admin_sections") {
      const role = input.action === "admin_sections" ? "schoolAdmin" : "officer";
      const uid = verifiedUid(request);
      if (!matchesId(uid)) throw disabled();
      const eligible = pilot.filter(entry => entry.schoolId === input.schoolId);
      if (!canonical && !eligible.length) return {sections: []};
      return db.runTransaction(async tx => {
        const time = now();
        const sections = [];
        const scopes = canonical ? await discoverCanonicalTvScopes({db, tx, schoolId:input.schoolId, uid, role}) : eligible;
        for (const scope of scopes) {
          try {
            const context = await loadClassTvContext({db, tx, scope, uid, now: time, resolveRoster});
            if (context.permissions[role] && typeof context.sectionName === "string" && context.sectionName.trim()) {
              sections.push({...scope, name: context.sectionName.trim().slice(0, 100)});
            }
          } catch (error) {
            if (error.code !== "permission-denied") throw error;
          }
        }
        return {sections};
      });
    }
    const scope = requestedTvScope(input, mode);
    if (!scope) throw disabled();
    const uid = verifiedUid(request);
    if (!matchesId(uid)) throw disabled();
    return db.runTransaction(async tx => {
      const time = now();
      const context = await loadClassTvContext({db, tx, scope, uid, now: time, resolveRoster});
      if (input.action === "access") return {...scope, permissions: context.permissions};
      if (input.action === "officer_list") return officerDirectory({db, tx, scope, uid, context, resolveRoster});
      if (input.action === "officer_set") return setOfficer({db, tx, scope, uid, input, now: time, context, resolveRoster});
      if (ADMIN_ACTIONS.has(input.action)) {
        if (!context.permissions.schoolAdmin) throw disabled();
        // The admin surface must not inherit adviser controls or draft visibility
        // even when the same account also advises this exact section.
        const permissions = {schoolAdmin: true, adviser: false, officer: false};
        const scopeId = canonicalKey(scope.yearId, scope.sectionId);
        if (input.action === "admin_notices") return listClassTvContent({db, tx, scope, uid, input, now: time, permissions, scopeId, schoolTimeZone:context.schoolTimeZone});
        const args = {db, tx, scope, scopeId, uid, now: time, context: {...context, permissions}, secret: null};
        if (input.action === "admin_display_disable") {
          return manageDisplayConfig({...args, input: {...input, action: "display_disable"}});
        }
        const settings = await manageDisplayConfig({...args, input: {action: "display_settings"}});
        const devices = await manageDisplayConfig({...args, input: {action: "display_device_list"}});
        return {...settings, leaseCount: devices.devices.length, devices:devices.devices};
      }
      if (DISPLAY_ACTIONS.has(input.action)) {
        return manageDisplayConfig({db, tx, scope, uid, input, now: time, context,
          scopeId: canonicalKey(scope.yearId, scope.sectionId),codeFormat:issuanceFormat(),
          secret: ["display_rotate_pin","display_access_code","display_rotate_code"].includes(input.action) ? pairingSecret() : null});
      }
      const content = {db, tx, scope, uid, input, now: time, permissions: context.permissions,
        scopeId: canonicalKey(scope.yearId, scope.sectionId),schoolTimeZone:context.schoolTimeZone,mediaEnabled:mediaPublicationEnabled()};
      if(input.action==="content_media_preview")return previewClassTvMedia(content);
      return input.action === "content_list" ? listClassTvContent(content) : changeClassTvContent(content);
    });
  };
}

module.exports = {readClassTvDocuments, createSchoolClassTvService, canonicalKey, loadActiveClassTvScope, isCurrentClassTvAdviser};
