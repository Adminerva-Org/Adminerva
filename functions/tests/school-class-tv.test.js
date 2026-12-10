"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {createSchoolClassTvService} = require("../school-class-tv.js");

const scope = {schoolId: "fixture", yearId: "year-a", sectionId: "section-a"};
const prefix = "schools/fixture/";
const key = uid => createHash("sha256").update(JSON.stringify([scope.yearId, scope.sectionId, uid])).digest("hex");
const adviserPath = prefix + "section_advisers/" + key("teacher");
const officerPath = prefix + "class_tv_officers/" + key("officer");
const grant = {...scope, status: "active", studentUid: "officer", personId: "person-a",
  adviserUid: "teacher", adviserRevision: 2, permission: "class_tv_content"};
function setup({overrides = {}, roster = [{personId: "person-a"}], pilot = "fixture/section-a/year-a"} = {}) {
  const membership = (...roles) => ({schoolId: "fixture", status: "active", roles});
  const rows = {
    "platform_schools/fixture": {state: "active"},
    [prefix + "academic_years/year-a"]: {schoolId: "fixture", status: "active", startDate: "2026-06-01", endDate: "2027-05-30"},
    [prefix + "sections/section-a"]: {schoolId: "fixture", status: "active"},
    [prefix + "memberships/admin"]: membership("school_admin"),
    [prefix + "memberships/teacher"]: membership("teacher"),
    [prefix + "memberships/teacher-other"]: membership("teacher"),
    [prefix + "memberships/officer"]: membership("student"),
    [prefix + "memberships/student"]: membership("student"),
    [prefix + "memberships/registrar"]: membership("registrar"),
    [adviserPath]: {...scope, status: "active", teacherUid: "teacher", revision: 2},
    [officerPath]: grant,
    [prefix + "people/person-a"]: {schoolId: "fixture", kind: "student", status: "active", authUid: "officer"},
    ...overrides
  };
  const tx = {get: async path => ({data: () => rows[path]})};
  let transactions = 0, rosterReads = 0;
  const db = {doc: path => path, runTransaction: fn => {transactions++; return fn(tx);}};
  const service = createSchoolClassTvService({db, resolveRoster: async input => {
    rosterReads++;
    assert.equal(input.tx, tx);
    assert.equal(input.sectionId, scope.sectionId);
    return roster;
  }, configuredPilot: () => pilot, now: () => Date.UTC(2026, 11, 10)});
  return {
    access: (uid, data = {}, auth = {}) => service({
      data: {action: "access", ...scope, ...data}, auth: {uid, token: {email_verified: true, ...auth}}
    }),
    reads: () => ({transactions, rosterReads})
  };
}
const denied = {code: "permission-denied"};

test("feature flag and exact pilot scope are enforced before reading school data", async () => {
  const off = setup({pilot: ""});
  await assert.rejects(off.access("admin"), denied);
  assert.equal(off.reads().transactions, 0);
  const current = setup();
  for (const field of ["schoolId", "sectionId", "yearId"]) {
    await assert.rejects(current.access("admin", {[field]: "foreign"}), denied);
  }
  assert.equal(current.reads().transactions, 0);
});

test("returns least-privilege flags for actual admins, advisers, and TV officers", async () => {
  const current = setup();
  assert.deepEqual(await current.access("admin"), {...scope, permissions: {schoolAdmin: true, adviser: false, officer: false}});
  assert.deepEqual(await current.access("teacher"), {...scope, permissions: {schoolAdmin: false, adviser: true, officer: false}});
  assert.equal(current.reads().rosterReads, 0);
  assert.deepEqual(await current.access("officer"), {...scope, permissions: {schoolAdmin: false, adviser: false, officer: true}});
  assert.equal(current.reads().rosterReads, 1);
});

test("no ordinary students, platform role substitution, or unrelated staff", async () => {
  const current = setup();
  for (const uid of ["student", "teacher-other", "registrar", "platform-admin"]) {
    await assert.rejects(current.access(uid, {roles: ["school_admin"]}), denied);
  }
  await assert.rejects(current.access("admin", {}, {email_verified: false}), {code: "unauthenticated"});
  assert.equal(current.reads().rosterReads, 0);
});

test("ended, foreign, attendance-only, or stale adviser appointments do not confer TV access", async () => {
  for (const row of [
    {...grant, status: "ended"}, {...grant, sectionId: "foreign"},
    {...grant, permission: "attendance_draft"}, {...grant, adviserRevision: 1}
  ]) {
    await assert.rejects(setup({overrides: {[officerPath]: row}}).access("officer"), denied);
  }
  await assert.rejects(setup({roster: []}).access("officer"), denied);
  const ended = setup({overrides: {[adviserPath]: {...scope, status: "ended", teacherUid: "teacher", revision: 2}}});
  await assert.rejects(ended.access("teacher"), denied);
  await assert.rejects(ended.access("officer"), denied);
});

test("suspension, archived sections and expired academic years deny every role", async () => {
  for (const overrides of [
    {"platform_schools/fixture": {state: "suspended"}},
    {[prefix + "sections/section-a"]: {schoolId: "fixture", status: "archived"}},
    {[prefix + "academic_years/year-a"]: {schoolId: "fixture", status: "active", startDate: "2025-06-01", endDate: "2026-05-30"}}
  ]) {
    const current = setup({overrides});
    for (const uid of ["admin", "teacher", "officer"]) await assert.rejects(current.access(uid), denied);
    assert.equal(current.reads().rosterReads, 0);
  }
});
