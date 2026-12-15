"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {createClassTvPairingService, authorizeClassTvDevice, createClassTvReleaseService, createClassTvMediaService, mediaDeliveryEnabled} = require("../school-class-tv-display.js");
const {createClassTvFeedService, attendanceSummary, publishedPrayers} = require("../school-class-tv-feed.js");
const {dayId} = require("../school-attendance.js");
const {createSchoolClassTvService, readClassTvDocuments} = require("../school-class-tv.js");

const scope = {schoolId: "fixture", yearId: "year-a", sectionId: "section-a"};
const prefix = "schools/fixture/";
const key = uid => createHash("sha256").update(JSON.stringify([scope.yearId, scope.sectionId, uid])).digest("hex");
const adviserPath = prefix + "section_advisers/" + key("teacher");
const officerPath = prefix + "class_tv_officers/" + key("officer");
const grant = {...scope, status: "active", studentUid: "officer", personId: "person-a",
  adviserUid: "teacher", adviserRevision: 2, revision: 1, permission: "class_tv_content"};
function setup({overrides = {}, roster = [{personId: "person-a", name: "Fixture Student", accountLinked: true}], pilot = "fixture/section-a/year-a", secret = Buffer.alloc(32, 41).toString("base64url"), issuanceFormat="base32_8_v2", lobbyEnabled=false,lobbyDeviceEnabled=false,departmentEnabled=false,departmentDeviceEnabled=false,queueEnabled=false,feedMediaEnabled=false} = {}) {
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
  const writes = [];
  let time = Date.UTC(2026, 11, 10);
  const readPaths = [];
  const tx = {
    get: async path => {
      if (typeof path === "string") { readPaths.push(path); return {exists:Object.hasOwn(rows,path),data: () => rows[path]}; }
      const docs = Object.entries(rows).filter(([key, row]) => key.startsWith(path.path + "/") &&
        key.slice(path.path.length + 1).includes("/") === false && path.filters.every(([field, op, value]) =>
          op === "==" ? row[field] === value : op === ">" ? row[field] > value : op === "array-contains-any" ? Array.isArray(row[field])&&row[field].some(item=>value.includes(item)) : op === "in" && value.includes(row[field])
        )).sort((a,b)=>path.orderField?(a[1][path.orderField]-b[1][path.orderField]):0).slice(0, path.max).map(([key, row]) => ({id: key.split("/").at(-1), data: () => row}));
      return {docs, size: docs.length};
    },
    set(path, row) {writes.push({path, row}); rows[path] = row;},
    create(path, row) {writes.push({path, row}); rows[path] = row;},
    delete(path) {delete rows[path];}
  };
  let transactions = 0, rosterReads = 0;
  const collection = path => ({
    doc: () => path + "/audit-" + writes.length,
    where(...filter) {return query(path, [filter]);}
  });
  const query = (path, filters, orderField=null) => ({
    where(...filter) {return query(path, [...filters, filter],orderField);},
    orderBy(field,direction) {assert.equal(direction,"asc");return query(path,filters,field);},
    limit(max) {return {path, filters, max,orderField};}
  });
  const db = {doc: path => path, collection, runTransaction: fn => {transactions++; return fn(tx);}};
  const service = createSchoolClassTvService({db, resolveRoster: async input => {
    rosterReads++;
    assert.equal(input.tx, tx);
    assert.equal(input.sectionId, scope.sectionId);
    return roster;
  }, configuredPilot: () => pilot, pairingSecret: () => secret, issuanceFormat:()=>issuanceFormat, lobbyEnabled:()=>lobbyEnabled,departmentEnabled:()=>departmentEnabled,queueEnabled:()=>queueEnabled, now: () => time});
  const pair = createClassTvPairingService({db, configuredPilot: () => pilot, pairingSecret: () => secret, lobbyEnabled:()=>lobbyDeviceEnabled,departmentEnabled:()=>departmentDeviceEnabled, now: () => time});
  return {
    channel: (uid,data={},auth={})=>service({data:{schoolId:scope.schoolId,...data},auth:{uid,token:{email_verified:true,...auth}}}),
    access: (uid, data = {}, auth = {}) => service({
      data: {action: "access", ...scope, ...data}, auth: {uid, token: {email_verified: true, ...auth}}
    }),
    lobbyFeed: input=>createClassTvFeedService({db,configuredPilot:()=>pilot,pairingSecret:()=>secret,lobbyEnabled:()=>lobbyDeviceEnabled,departmentEnabled:()=>departmentDeviceEnabled,queueEnabled:()=>queueEnabled,now:()=>time})(input),
    lobbyRelease: input=>createClassTvReleaseService({db,configuredPilot:()=>pilot,pairingSecret:()=>secret,lobbyEnabled:()=>lobbyDeviceEnabled,departmentEnabled:()=>departmentDeviceEnabled,now:()=>time})(input),
    release: (input, extra = {}) => createClassTvReleaseService({db, configuredPilot: () => pilot, pairingSecret: () => secret, now: () => time})({...scope, ...input, ...extra}),
    feed: (input, extra = {}, observation) => createClassTvFeedService({db, configuredPilot: () => pilot, pairingSecret: () => secret, mediaEnabled:()=>feedMediaEnabled, now: () => time})({...scope, ...input, ...extra},observation),
    media: (input, extra={}, enabled=true) => createClassTvMediaService({db,configuredPilot:()=>pilot,pairingSecret:()=>secret,deliveryEnabled:()=>enabled,now:()=>time})({...scope,...input,...extra}),
    pairCode: (code, source = "a".repeat(43)) => pair({code},source),
    pair: (pin, extra = {}, trustedSource = "a".repeat(43)) => pair({...scope, pin, ...extra}, trustedSource),
    authorize: (input, eligible = [scope]) => authorizeClassTvDevice({db, tx, scope, input, allowedPilot: eligible, secret, now: time}),
    advanceBy: ms => {time += ms;}, reads: () => ({transactions, rosterReads}), writes, readPaths, rows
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

const draft = {action: "officer_set", personId: "person-a",
  enabled: true, expectedRevision: 0};

test("adviser can appoint an eligible TV officer atomically with an audit event", async () => {
  const current = setup({overrides: {[officerPath]: undefined}});
  const result = await current.access("teacher", draft);
  assert.deepEqual(result, {active: true, revision: 1, changed: true});
  assert.deepEqual(current.writes.map(write => write.row.action || write.row.permission),
    ["class_tv_content", "officer_appointed"]);
  assert.equal(current.writes[1].row.actorUid, "teacher");
  assert.equal((await current.access("officer")).permissions.officer, true);
  assert.deepEqual(await current.access("teacher", {...draft, expectedRevision: 1}),
    {active: true, revision: 1, changed: false});
  assert.equal(current.writes.length, 2);
});

test("officer appointments reject non-advisers, out-of-roster targets and stale revisions without writing", async () => {
  const current = setup({overrides: {[officerPath]: undefined}, roster: []});
  for (const uid of ["admin", "student", "teacher-other"]) {
    await assert.rejects(current.access(uid, draft), denied);
  }
  await assert.rejects(current.access("teacher", draft), denied);
  await assert.rejects(current.access("teacher", {...draft, expectedRevision: 4}), {code: "failed-precondition"});
  assert.deepEqual(current.writes, []);
});

test("adviser can revoke a departed officer without needing stale enrollment", async () => {
  const current = setup({roster: [], overrides: {[officerPath]: {...grant, revision: 7}}});
  const result = await current.access("teacher", {action: "officer_set", appointmentId: key("officer"),
    enabled: false, expectedRevision: 7});
  assert.deepEqual(result, {active: false, revision: 8, changed: true});
  assert.equal(current.writes[0].row.status, "ended");
  assert.equal(current.writes[1].row.action, "officer_revoked");
  assert.equal(current.reads().rosterReads, 0);
  await assert.rejects(current.access("officer"), denied);
});

const contentDraft = {action: "content_draft", itemId: "upcoming-activity", expectedRevision: 0,
  kind: "reminder", title: "Bring your notebook", body: "For our next activity."};
const start = Date.UTC(2026, 11, 10);
const publish = {action: "content_publish", itemId: contentDraft.itemId, expectedRevision: 1,
  screenSafe: true, visibleUntil: start + 60_000};

test("a TV officer drafts content; adviser reviews only the exact stored revision", async () => {
  const current = setup();
  assert.deepEqual(await current.access("officer", contentDraft),
    {itemId: contentDraft.itemId, status: "draft", revision: 1});
  await assert.rejects(current.access("officer", publish), denied);
  await assert.rejects(current.access("admin", publish), denied);
  await assert.rejects(current.access("teacher", {...publish, expectedRevision: 0}), {code: "failed-precondition"});
  await assert.rejects(current.access("teacher", {...publish, screenSafe: false}), {code: "invalid-argument"});
  assert.deepEqual(await current.access("teacher", {...publish, title: "must not replace the reviewed text"}),
    {itemId: contentDraft.itemId, status: "published", revision: 2});
  assert.equal(current.writes[2].row.title, contentDraft.title);
  assert.equal(current.writes[2].row.audience, "class-display");
  assert.equal(current.writes[2].row.visibleFrom, start);
  assert.deepEqual(current.writes.filter(w => w.row.action).map(w => w.row.action),
    ["content_draft_saved", "content_published"]);
  assert.equal(current.writes[3].row.title, undefined);
  await assert.rejects(current.access("officer", {...contentDraft, expectedRevision: 2}), denied);
});

test("an adviser can withdraw a published item without leaving it displayable", async () => {
  const current = setup();
  await current.access("officer", contentDraft);
  await current.access("teacher", publish);
  const withdrawal = {action: "content_withdraw", itemId: contentDraft.itemId, expectedRevision: 2};
  await assert.rejects(current.access("officer", withdrawal), denied);
  assert.deepEqual(await current.access("teacher", withdrawal),
    {itemId: contentDraft.itemId, status: "withdrawn", revision: 3});
  assert.equal(current.writes[4].row.audience, undefined);
  assert.equal(current.writes[5].row.action, "content_withdrawn");
});

test("moderation rejects unsupported content and invalid display windows without writes", async () => {
  const current = setup();
  for (const invalid of [{kind: "grade"}, {title: "x".repeat(101)}, {title: "line\nbreak"}]) {
    await assert.rejects(current.access("officer", {...contentDraft, ...invalid}), {code: "invalid-argument"});
  }
  await current.access("officer", contentDraft);
  for (const invalid of [{visibleUntil: start}, {visibleUntil: start + 31 * 86_400_000}, {visibleFrom: start - 1}]) {
    await assert.rejects(current.access("teacher", {...publish, ...invalid}), {code: "invalid-argument"});
  }
  assert.equal(current.writes.length, 2);
});

test("management lists are scoped to the viewer and never return author identifiers", async () => {
  const current = setup(), request = {action: "content_list"};
  await current.access("officer", contentDraft);
  await current.access("teacher", {...contentDraft, itemId: "teacher-draft", title: "Teacher-only draft"});
  await current.access("teacher", {...contentDraft, itemId: "tomorrow", title: "Future event"});
  await current.access("teacher", {...publish, itemId: "tomorrow", visibleFrom: start + 1000});
  assert.deepEqual((await current.access("admin", request)).items, []);
  assert.deepEqual((await current.access("officer", request)).items.map(x => x.itemId), [contentDraft.itemId]);
  let adviser = (await current.access("teacher", request)).items;
  assert.equal(adviser.length, 3);
  assert.equal(adviser.find(x => x.itemId === contentDraft.itemId).canEdit, false);
  assert.equal(adviser.find(x => x.itemId === contentDraft.itemId).canPublish, true);
  await current.access("teacher", publish);
  const admin = (await current.access("admin", request)).items;
  assert.deepEqual(admin.map(x => x.itemId), [contentDraft.itemId]);
  assert.equal(admin[0].canWithdraw, false);
  assert.equal(admin[0].authorUid, undefined);
  assert.equal(admin[0].studentUid, undefined);
  assert.equal(admin[0].live, true);
  assert.equal((await current.access("teacher", request)).items.find(x => x.itemId === contentDraft.itemId).canWithdraw, true);
  await assert.rejects(current.access("student", request), denied);
});

test("expired publications do not consume the working notice limit for any role", async () => {
  const scopeId = createHash("sha256").update(JSON.stringify([scope.yearId, scope.sectionId])).digest("hex");
  const path = prefix + "class_tv_publications/" + scopeId + "_";
  const published = {...scope,scopeId,status:"published",audience:"class-display",title:"Current notice",body:"",
    kind:"reminder",authorUid:"officer",revision:2,updatedAtMs:start,visibleFrom:start-1000};
  const overrides = Object.fromEntries(Array.from({length:105},(_, i) => [path+"expired-"+i,
    {...published,itemId:"expired-"+i,visibleUntil:start}]));
  overrides[prefix+"sections/"+scope.sectionId] = {...scope,status:"active",name:"Fixture section"};
  overrides[path+"active"] = {...published,itemId:"active",visibleUntil:start+60_000};
  const current = setup({overrides});
  for (const uid of ["teacher","officer","admin"]) {
    assert.deepEqual((await current.access(uid,{action:"content_list"})).items.map(x=>x.itemId),["active"]);
  }
  const device = await current.pair((await rotate(current)).pin);
  assert.deepEqual((await current.feed(device)).items.map(x=>x.title),["Current notice"]);
  assert.equal(current.writes.filter(x=>x.path.includes("class_tv_publications")).length,0);
});

test("foreign-scope and inconsistent TV content rows are withheld from management lists", async () => {
  const sid = createHash("sha256").update(JSON.stringify([scope.yearId, scope.sectionId])).digest("hex");
  const contentRoot = prefix + "class_tv_publications/";
  const row = {...scope, scopeId: sid, itemId: "ok", authorUid: "officer", updatedAtMs: start,
    revision: 1, title: "Room change", kind: "reminder", status: "draft"};
  const current = setup({overrides: {
    [contentRoot + sid + "_ok"]: row,
    [contentRoot + sid + "_cross"]: {...row, itemId: "cross", sectionId: "other"},
    [contentRoot + sid + "_wrong"]: {...row, itemId: "invalid"}
  }});
  assert.deepEqual((await current.access("teacher", {action: "content_list"})).items.map(x => x.itemId), ["ok"]);
});

test("only the current adviser can list candidates and opaque TV appointment IDs", async () => {
  const current = setup({roster: [
    {personId: "person-a", name: "Fixture Student", accountLinked: true, studentNumber: "private"},
    {personId: "unlinked", name: "Unlinked student", accountLinked: false}
  ]});
  const request = {action: "officer_list"};
  for (const role of ["admin", "officer", "teacher-other"]) await assert.rejects(current.access(role, request), denied);
  assert.deepEqual(await current.access("teacher", request), {
    candidates: [{personId: "person-a", name: "Fixture Student"}],
    appointments: [{appointmentId: key("officer"), personId: "person-a", revision: 1,
      active: true, currentAdviser: true, onRoster: true}]
  });
  assert.deepEqual(current.writes, []);
});

test("directory retains departed appointments for revocation but does not expose names off the roster", async () => {
  const current = setup({roster: []});
  const data = await current.access("teacher", {action: "officer_list"});
  assert.deepEqual(data.candidates, []);
  assert.equal(data.appointments[0].onRoster, false);
  assert.equal(data.appointments[0].name, undefined);
  assert.equal(data.appointments[0].studentUid, undefined);
  await assert.rejects(current.access("teacher", {action: "officer_set", enabled: false,
    appointmentId: "a".repeat(64), expectedRevision: 1}), {code: "failed-precondition"});
  assert.deepEqual(current.writes, []);
});

test("the client cannot substitute a supplied account identity for the verified person", async () => {
  const current = setup({overrides: {[officerPath]: undefined}});
  await current.access("teacher", {...draft, studentUid: "unrelated"});
  assert.equal(current.writes[0].row.studentUid, "officer");
});

test("active adviser can rotate the display PIN once and audits contain no PIN or verifier", async () => {
  const current = setup(), rotate = {action: "display_rotate_pin", expectedRevision: 0};
  await assert.rejects(current.access("admin", rotate), denied);
  await assert.rejects(current.access("officer", rotate), denied);
  const result = await current.access("teacher", rotate);
  assert.match(result.pin, /^[0-9]{10}$/);
  assert.equal(result.revision, 1);
  assert.equal(result.configuredByCurrentAdviser, true);
  assert.equal(current.writes[0].row.pin, undefined);
  assert.equal(current.writes[0].row.adviserUid, "teacher");
  assert.equal(current.writes[0].row.adviserRevision, 2);
  assert.equal(current.writes[1].row.action, "display_pin_rotated");
  assert.equal(current.writes[1].row.pinVerifier, undefined);
  assert.equal((await current.access("teacher", {action: "display_settings"})).pin, undefined);
  assert.equal((await current.access("admin", {action: "display_settings"})).configuredByCurrentAdviser, undefined);
  await assert.rejects(current.access("teacher", rotate), {code: "failed-precondition"});
  assert.equal(current.writes.length, 2);
});

test("admin emergency disable removes PIN material; only a new adviser rotation can enable", async () => {
  const current = setup();
  await current.access("teacher", {action: "display_rotate_pin", expectedRevision: 0});
  const result = await current.access("admin", {action: "display_disable", expectedRevision: 1});
  assert.deepEqual(result, {enabled: false, revision: 2, canDisable: true, canRotate: false});
  assert.equal(current.writes[2].row.pinVerifier, undefined);
  assert.equal(current.writes[2].row.pinSalt, undefined);
  assert.equal(current.writes[3].row.action, "display_disabled");
  await assert.rejects(current.access("teacher", {action: "display_rotate_pin", expectedRevision: 1}),
    {code: "failed-precondition"});
  await current.access("teacher", {action: "display_rotate_pin", expectedRevision: 2});
  assert.equal(current.writes[4].row.pinEpoch, 2);
});

test("missing secret cannot enable a classroom display or write an audit event", async () => {
  const current = setup({secret: ""});
  await assert.rejects(current.access("teacher", {action: "display_rotate_pin", expectedRevision: 0}),
    {code: "failed-precondition"});
  assert.deepEqual(current.writes, []);
});


const rotate = (setup, expectedRevision = 0) =>
  setup.access("teacher", {action: "display_rotate_pin", expectedRevision});

test("PIN pairs independently of login, persists only the keyed device record, and audits success", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const result = await current.pair(pin);
  assert.equal(result.paired, true);
  assert.equal(result.expiresAtMs, Date.UTC(2026, 11, 10) + 30 * 86400000);
  assert.deepEqual(Object.keys(result).sort(), ["deviceId", "expiresAtMs", "paired", "token"]);
  assert.equal(current.reads().rosterReads, 0);
  const record = current.writes.find(({path}) => path.endsWith("class_tv_devices/" + result.deviceId)).row;
  assert.equal(record.state, "active");
  assert.equal(record.pinEpoch, 1);
  assert.equal(record.schoolId, scope.schoolId);
  assert.equal(record.token, undefined);
  assert.equal(record.pin, undefined);
  const audit = current.writes.find(({row}) => row.action === "display_device_paired").row;
  assert.equal(audit.deviceId, result.deviceId);
  assert.equal(audit.verifier, undefined);
  assert.equal(audit.token, undefined);
});

test("invalid locators, malformed PINs and missing configuration fail before storage", async () => {
  const current = setup();
  assert.deepEqual(await current.pair("1234567890", {sectionId: "other"}), {paired: false});
  assert.deepEqual(await current.pair("123"), {paired: false});
  assert.equal(current.reads().transactions, 0);
  const unconfigured = setup({secret: ""});
  assert.deepEqual(await unconfigured.pair("1234567890"), {paired: false});
  assert.equal(unconfigured.reads().transactions, 0);
});

test("failed PIN attempts consume a durable section quota shared across requests", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const wrong = pin === "0000000000" ? "0000000001" : "0000000000";
  for (let i = 0; i < 24; i++) assert.deepEqual(await current.pair(wrong, {source: "untrusted"}, "a".repeat(42) + "abcdefghijklmnopqrstuvwxyz"[i]), {paired: false});
  const writes = current.writes.length;
  const reads = current.readPaths.length;
  assert.deepEqual(await current.pair(pin), {paired: false});
  assert.equal(current.writes.length, writes);
  assert.equal(current.readPaths.length, reads + 1);
  current.advanceBy(15 * 60 * 1000);
  assert.equal((await current.pair(pin)).paired, true);
});

test("the pilot has three simultaneous leases, releases expired capacity, and scopes new leases to PIN rotation", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const ids = new Set();
  for (let i = 0; i < 3; i++) {
    const result = await current.pair(pin);
    assert.equal(result.paired, true);
    ids.add(result.deviceId);
  }
  assert.equal(ids.size, 3);
  assert.deepEqual(await current.pair(pin), {paired: false});
  current.advanceBy(30 * 86400000);
  assert.equal((await current.pair(pin)).paired, true);
  const update = await rotate(current, 1);
  const result = await current.pair(update.pin);
  assert.equal(result.paired, true);
  const pool = current.writes.filter(({path}) => path.includes("class_tv_device_pools")).at(-1).row;
  assert.deepEqual(pool.leases.map(row => row.deviceId), [result.deviceId]);
  assert.equal(pool.pinEpoch, 2);
});

test("pairing revalidates the active adviser, school, section and year, and respects emergency shutdown", async () => {
  for (const [path, patch] of [
    [adviserPath, {revision: 3}],
    [adviserPath, {status: "ended"}],
    [prefix + "memberships/teacher", {status: "suspended"}],
    ["platform_schools/fixture", {state: "suspended"}],
    [prefix + "academic_years/year-a", {endDate: "2026-11-30"}],
    [prefix + "sections/section-a", {status: "archived"}]
  ]) {
    const current = setup();
    const {pin} = await rotate(current);
    current.rows[path] = {...current.rows[path], ...patch};
    assert.deepEqual(await current.pair(pin), {paired: false});
    assert.equal(current.writes.some(({row}) => row.action === "display_device_paired"), false);
  }
  const current = setup();
  const {pin} = await rotate(current);
  await current.access("admin", {action: "display_disable", expectedRevision: 1});
  assert.deepEqual(await current.pair(pin), {paired: false});
});

test("the adviser can revoke just one device, with an audit event and no stored verifier", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const first = await current.pair(pin);
  const second = await current.pair(pin);
  const third = await current.pair(pin);
  assert.deepEqual(await current.authorize(first), {expiresAtMs: first.expiresAtMs});
  assert.equal(await current.authorize(first, []), null);
  const list = {action: "display_device_list"};
  const before = await current.access("teacher", list);
  assert.deepEqual(before, {revision: 1, canRevoke: true, devices: [first, second, third].map(
    ({deviceId, expiresAtMs}) => ({deviceId, expiresAtMs, pairedAtMs:Date.UTC(2026,11,10),lastVerifiedFeedAtMs:null})
  )});
  assert.equal((await current.access("admin", list)).canRevoke, false);
  await assert.rejects(current.access("officer", list), denied);
  const revoke = {action: "display_device_revoke", expectedRevision: 1, deviceId: first.deviceId};
  await assert.rejects(current.access("admin", revoke), denied);
  await assert.rejects(current.access("teacher", {...revoke, expectedRevision: 0}), {code: "failed-precondition"});
  assert.deepEqual(await current.access("teacher", revoke), {revoked: true});
  const row = current.rows[prefix + "class_tv_devices/" + first.deviceId];
  assert.equal(row.state, "revoked");
  assert.equal(row.verifier, undefined);
  assert.equal(await current.authorize(first), null);
  assert.deepEqual(await current.authorize(second), {expiresAtMs: second.expiresAtMs});
  assert.equal(current.rows[prefix + "class_tv_devices/" + second.deviceId].state, "active");
  assert.deepEqual((await current.access("teacher", list)).devices.map(row => row.deviceId), [second.deviceId, third.deviceId]);
  const audit = current.writes.filter(({row}) => row.action === "display_device_revoked").map(({row}) => row);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].deviceId, first.deviceId);
  assert.equal(audit[0].actorUid, "teacher");
  assert.equal(audit[0].token, undefined);
  await assert.rejects(current.access("teacher", revoke), {code: "failed-precondition"});
  assert.equal((await current.pair(pin)).paired, true);
});

test("device management ignores expired and prior-rotation leases and denies mismatched records", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const first = await current.pair(pin);
  const revoke = {action: "display_device_revoke", expectedRevision: 1, deviceId: first.deviceId};
  const path = prefix + "class_tv_devices/" + first.deviceId;
  current.rows[path] = {...current.rows[path], sectionId: "elsewhere"};
  await assert.rejects(current.access("teacher", revoke), {code: "failed-precondition"});
  assert.equal(current.rows[path].state, "active");
  current.advanceBy(30 * 86400000);
  assert.deepEqual((await current.access("teacher", {action: "display_device_list"})).devices, []);
  const second = await current.pair(pin);
  await rotate(current, 1);
  assert.equal(await current.authorize(second), null);
  assert.deepEqual((await current.access("teacher", {action: "display_device_list"})).devices, []);
  await assert.rejects(current.access("teacher", {...revoke, deviceId: second.deviceId, expectedRevision: 2}),
    {code: "failed-precondition"});
});

const canonicalFeedRows = () => {
  const from = Date.UTC(2026, 11, 10);
  const scopeId = createHash("sha256").update(JSON.stringify([scope.yearId, scope.sectionId])).digest("hex");
  const row = {...scope, programId: "prog-a", termId: "term-a", subjectId: "sub-a", status: "active"};
  return {
    [prefix + "sections/section-a"]: {...scope, name: "Session room", status: "active", adviserName: "NOT DISPLAYED"},
    [prefix + "terms/term-a"]: {schoolId: scope.schoolId, yearId: scope.yearId, status: "active",
      startDate: "2026-12-10", endDate: "2027-02-10"},
    [prefix + "subjects/sub-a"]: {schoolId: scope.schoolId, name: "Programming", status: "active", staffUid: "hidden"},
    [prefix + "course_offerings/sched-a"]: row,
    [prefix + "class_schedules/sched-a"]: {...row, offeringId: "sched-a", meetings: [
      {day: "thu", startTime: "09:00", endTime: "10:00", room: "not projected", teacher: "not projected"},
      {day: "fri", startTime: "08:00", endTime: "09:00"}]},
    [prefix + "class_tv_publications/approved"]: {...scope, scopeId, audience: "class-display", status: "published",
      kind: "reminder", title: "Bring materials", body: "Paper", visibleFrom: from - 1, visibleUntil: from + 7000,
      authorUid: "hidden", privateNote: "not projected"},
    [prefix + "class_tv_publications/draft"]: {...scope, scopeId, audience: "class-display", status: "draft",
      kind: "reminder", title: "Draft", visibleFrom: from - 1, visibleUntil: from + 9000},
    [prefix + "class_tv_publications/other-section"]: {...scope, scopeId, sectionId: "wrong",
      audience: "class-display", status: "published", kind: "reminder", title: "wrong",
      visibleFrom: from - 1, visibleUntil: from + 9000}
  };
};

test("TV feed returns today's official timetable and only approved same-scope publications", async () => {
  const current = setup({overrides: canonicalFeedRows()});
  const {pin} = await rotate(current);
  const device = await current.pair(pin);
  const before = current.writes.length;
  const now = Date.UTC(2026, 11, 10);
  assert.deepEqual(await current.feed(device), {
    label: "Session room", channelType:"classroom", displayMode:"operational_tv", leaseExpiresAtMs: device.expiresAtMs, validUntil: now + 7000, serverNow: now, scheduleState: "ready", itemState: "ready",
    schoolNoticeState:"ready",schoolNotices:[],timeZone: "Asia/Manila", date: "2026-12-10", attendance:{state:"not_recorded"}, prayers:{}, schedule: [{startTime: "09:00", endTime: "10:00", subject: "Programming"}],
    items: [{title: "Bring materials", kind: "reminder", body: "Paper", visibleUntil: now + 7000}]
  });
  current.advanceBy(7000);
  assert.deepEqual((await current.feed(device)).items, []);
  assert.equal(current.writes.length, before+1);
  assert.equal(current.reads().rosterReads, 0);
});

test("TV feed rejects revoked, expired, foreign and tampered credentials before reading display content", async () => {
  const current = setup({overrides: canonicalFeedRows()});
  const {pin} = await rotate(current);
  const first = await current.pair(pin);
  const second = await current.pair(pin);
  assert.equal(await current.feed(first, {sectionId: "different"}), null);
  assert.equal(await current.feed(first, {token: first.token.slice(0, -1)}), null);
  await current.access("teacher", {action: "display_device_revoke", expectedRevision: 1, deviceId: first.deviceId});
  assert.equal(await current.feed(first), null);
  current.advanceBy(30 * 86400000);
  assert.equal(await current.feed(second), null);
  assert.ok(!current.readPaths.some(path => path.includes("subjects/")));
});

test("TV distinguishes out-of-term schedules from invalid calendar or scope data", async () => {
  const current = setup({overrides: canonicalFeedRows()});
  const {pin} = await rotate(current);
  const device = await current.pair(pin);
  const path = prefix + "terms/term-a";
  const term = current.rows[path];
  for (const change of [{startDate:"2026-12-11"},{status:"archived"}]) {
    current.rows[path] = {...term,...change};
    const feed = await current.feed(device);
    assert.equal(feed.scheduleState,"ready");
    assert.deepEqual(feed.schedule,[]);
  }
  for (const change of [{startDate:null},{startDate:"2026-02-30"},{endDate:"2027-13-01"},
    {startDate:"2027-02-11"},{schoolId:"other"},{yearId:"other"}]) {
    current.rows[path] = {...term,...change};
    const feed = await current.feed(device);
    assert.equal(feed.scheduleState,"unavailable",JSON.stringify(change));
    assert.deepEqual(feed.schedule,[]);
    assert.equal(feed.items.length,1);
  }
  delete current.rows[path];
  assert.equal((await current.feed(device)).scheduleState,"unavailable");
});

test("the display validity ends at school midnight or device expiry, whichever is first", async () => {
  const current = setup({overrides: canonicalFeedRows()});
  current.advanceBy(15 * 60 * 60 * 1000 + 59 * 60 * 1000 + 50 * 1000);
  const {pin} = await rotate(current);
  const device = await current.pair(pin);
  const beforeMidnight = await current.feed(device);
  assert.equal(beforeMidnight.validUntil, beforeMidnight.serverNow + 10_000);
  // Preserve the original short-lease boundary test for legacy records.
  const row = current.rows[prefix + "class_tv_devices/" + device.deviceId];
  delete row.leaseVersion; delete row.renewedAtMs;
  row.expiresAtMs = row.createdAtMs + 8 * 60 * 60 * 1000;
  // A real legacy lease has matching device and pool expiries. Changing only
  // the device record would simulate a corrupt pool rather than a legacy lease.
  const pool=current.rows[prefix+"class_tv_device_pools/"+row.scopeId];
  pool.leases=pool.leases.map(lease=>lease.deviceId===device.deviceId?{...lease,expiresAtMs:row.expiresAtMs}:lease);
  current.advanceBy(8 * 60 * 60 * 1000 - 5000);
  const beforeExpiry = await current.feed(device);
  assert.equal(beforeExpiry.validUntil, row.expiresAtMs);
});

test("notice duration is anchored to server time and cannot bypass consent or override the window", async () => {
  const current = setup();
  await current.access("officer", contentDraft);
  const input = {action: "content_publish", itemId: contentDraft.itemId, expectedRevision: 1,
    screenSafe: true, durationMs: 86400000, now: 1};
  await assert.rejects(current.access("officer", input), denied);
  await assert.rejects(current.access("teacher", {...input, screenSafe: false}), {code: "invalid-argument"});
  await assert.rejects(current.access("teacher", {...input, visibleUntil: Date.UTC(2027, 0, 1)}), {code: "invalid-argument"});
  await assert.rejects(current.access("teacher", {...input, durationMs: 31 * 86400000}), {code: "invalid-argument"});
  assert.equal((await current.access("teacher", input)).status, "published");
  const published = current.writes.find(({row}) => row.status === "published").row;
  assert.equal(published.visibleFrom, Date.UTC(2026, 11, 10));
  assert.equal(published.visibleUntil, Date.UTC(2026, 11, 11));
});

test("officer discovery returns only current appointed sections in the selected pilot school", async () => {
  const label = {...scope, status: "active", name: "Fixture classroom", privateLabel: "keep private"};
  const current = setup({overrides: {[prefix + "sections/section-a"]: label}});
  const action = {action: "officer_sections", sectionId: undefined, yearId: undefined, role: "officer"};
  assert.deepEqual(await current.access("officer", action), {sections: [{...scope, name: label.name}]});
  for (const uid of ["student", "admin", "teacher", "unassigned"]) {
    assert.deepEqual(await current.access(uid, action), {sections: []});
  }
  assert.deepEqual(await current.access("officer", {...action, schoolId: "other"}), {sections: []});
  await assert.rejects(current.access("officer", action, {email_verified: false}), {code: "unauthenticated"});
  current.rows[officerPath] = {...grant, status: "ended"};
  assert.deepEqual(await current.access("officer", action), {sections: []});
  await assert.rejects(current.access("officer", {action: "content_list"}), denied);
});

test("admin oversight is scoped and does not inherit adviser draft, officer or PIN controls", async () => {
  const current = setup({overrides: {
    [prefix + "sections/section-a"]: {...scope, name: "Fixture classroom", status: "active"},
    [prefix + "memberships/teacher"]: {schoolId: "fixture", status: "active", roles: ["school_admin","teacher"]}
  }});
  const {pin} = await rotate(current);
  const device = await current.pair(pin);
  const sections = {action: "admin_sections"};
  const view = {action: "admin_display_view"};
  assert.deepEqual(await current.access("admin", sections), {sections: [{...scope, name:"Fixture classroom"}]});
  assert.deepEqual(await current.access("officer", sections), {sections: []});
  assert.deepEqual(await current.access("admin", {...sections, schoolId: "other"}), {sections: []});
  for (const uid of ["officer","teacher-other","platform-admin"]) await assert.rejects(current.access(uid, view), denied);
  const settings = await current.access("teacher", view);
  assert.deepEqual(settings, {enabled:true, revision:1, canRotate:false, canDisable:true, leaseCount:1,devices:[{deviceId:device.deviceId,expiresAtMs:device.expiresAtMs,pairedAtMs:Date.UTC(2026,11,10),lastVerifiedFeedAtMs:null}]});
  await current.access("officer", contentDraft);
  assert.equal((await current.access("teacher", {action:"content_list"})).items.length, 1);
  assert.deepEqual(await current.access("teacher",{action:"admin_notices"}), {items: []});
  await current.access("teacher", {...publish, visibleUntil:Date.UTC(2026, 11, 11)});
  const notices = await current.access("teacher", {action:"admin_notices"});
  assert.equal(notices.items.length, 1);
  assert.equal(notices.items[0].status, "published");
  assert.equal(notices.items[0].canWithdraw, false);
  const disable = {action: "admin_display_disable", expectedRevision: 1};
  await assert.rejects(current.access("officer", disable), denied);
  await assert.rejects(current.access("admin", {...disable, expectedRevision: 0}), {code:"failed-precondition"});
  assert.equal((await current.access("admin", disable)).enabled, false);
  assert.equal(await current.authorize(device), null);
  assert.equal(current.writes.at(-1).row.action, "display_disabled");
  assert.equal(current.writes.at(-1).row.actorUid, "admin");
});

test("browser-supplied source is ignored and trusted sources have independent bounds", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const wrong = pin === "0000000000" ? "0000000001" : "0000000000";
  for (let i = 0; i < 8; i++) assert.deepEqual(await current.pair(wrong, {source: String(i)}), {paired:false});
  assert.deepEqual(await current.pair(pin, {source: "other"}), {paired:false});
  assert.deepEqual(await current.pair(pin, {}, "raw IP is not a source key"), {paired:false});
  assert.equal((await current.pair(pin, {}, "b".repeat(43))).paired, true);
  current.advanceBy(15 * 60 * 1000);
  assert.equal((await current.pair(pin)).paired, true);
});

test("display HTTP requires a trusted proxy and exact origin, and rejects unexpected credentials", async () => {
  const {createClassTvHttpHandler} = require("../school-class-tv-http.js");
  const origin = "https://tv.example.invalid", proof = Buffer.alloc(32, 2).toString("base64url");
  const source = "a".repeat(43), calls = [];
  const pair = async (data, from) => {calls.push({data, from});return {paired:true};};
  const observations=[];
  const feed = async (data, observation) => {observations.push(observation);return null;};
  const release = async () => ({released:true});
  const media=async data=>({available:true,bytes:Buffer.from([255,216,255,217]),assetId:data.assetId,serverNow:100,validUntil:200});
  const http = createClassTvHttpHandler({pair, feed, release, media, configuredOrigin: () => origin, proxySecret: () => proof});
  async function send({path="/api/class-tv/pair",url=path, method="POST", headers={}, data={...scope,pin:"0000000000"}} = {}) {
    const req = {path,url,method,rawBody:Buffer.from(JSON.stringify(data)), get: name =>
      ({origin,"content-type":"application/json", "x-adminerva-tv-proxy":proof, "x-adminerva-tv-source":source, ...headers})[name]};
    const reply = {headers:{},set(name,value){this.headers[name]=value;return this;},status(code){this.code=code;return this;},
      json(body){this.body=body;return this;},send(body){this.body=body;return this;}};
    await http(req,reply);
    assert.equal(reply.headers["Cache-Control"], "no-store");
    return reply;
  }
  assert.equal((await send({headers:{"x-adminerva-tv-proxy":"b".repeat(43)}})).code,404);
  assert.equal((await send({headers:{origin:"https://different.invalid"}})).code,404);
  assert.equal((await send({headers:{"x-adminerva-tv-source":"client IP"}})).code,404);
  assert.equal((await send({path:"/api/class-tv/admin"})).code,404);
  assert.equal((await send({url:"/api/class-tv/pair?ignored=1"})).code,404);
  assert.equal((await send({method:"GET"})).code,405);
  assert.equal((await send({data:{...scope,pin:"0000000000",source}})).code,400);
  assert.equal(calls.length,0);
  assert.equal((await send()).code,200);
  assert.deepEqual(calls,[{data:{...scope,pin:"0000000000"},from:source}]);
  const credential = {...scope,deviceId:"a".repeat(22),token:"b".repeat(43)};
  assert.equal((await send({path:"/api/class-tv/feed",data:credential})).code,403);
  const headers={"x-adminerva-tv-gateway-release":"a".repeat(64),"x-adminerva-tv-shell-release":"b".repeat(64)};
  assert.equal((await send({path:"/api/class-tv/feed",data:credential,headers})).code,403);
  assert.equal((await send({path:"/api/class-tv/feed",data:credential,headers:{...headers,"x-adminerva-tv-shell-release":"invalid"}})).code,403);
  assert.equal((await send({path:"/api/class-tv/feed",data:credential,headers:{...headers,"x-adminerva-tv-proxy":"b".repeat(43)}})).code,404);
  assert.deepEqual(observations,[undefined,{gatewayRelease:"a".repeat(64),shellRelease:"b".repeat(64)},{gatewayRelease:"a".repeat(64),shellRelease:null}]);
  assert.deepEqual((await send({path:"/api/class-tv/release",data:credential})).body,{released:true});
  const request={path:"/api/class-tv/media",data:{...credential,itemId:"notice",revision:2,assetId:"a".repeat(64)}};
  assert.equal((await send({...request,headers:{"x-adminerva-tv-proxy":"b".repeat(43)}})).code,404);
  assert.equal((await send({...request,data:{...request.data,url:"https://example.invalid"}})).code,400);
  assert.equal((await send({...request,data:{...request.data,revision:0}})).code,400);
  const poster=await send(request);assert.equal(poster.code,200);assert.equal(poster.headers["Content-Type"],"image/jpeg");assert.equal(poster.headers["X-Adminerva-TV-Media-Ttl-Ms"],"100");assert.ok(Buffer.isBuffer(poster.body));
});

test("a paired display can release only its own slot and leave other devices running", async () => {
  const current = setup();
  const {pin} = await rotate(current);
  const a = await current.pair(pin), b = await current.pair(pin), c = await current.pair(pin);
  assert.deepEqual(await current.pair(pin), {paired:false});
  const before = current.writes.length;
  assert.equal(await current.release(a, {deviceId:b.deviceId}), null);
  assert.equal(await current.release(a, {sectionId:"outside"}), null);
  assert.equal(current.writes.length, before);
  assert.deepEqual(await current.release(a),{released:true});
  assert.equal(await current.authorize(a),null);
  assert.ok(await current.authorize(b));
  assert.ok(await current.authorize(c));
  assert.equal(await current.release(a),null);
  assert.equal((await current.pair(pin)).paired,true);
  const audit = current.writes.find(({row})=>row.action==="display_device_released").row;
  assert.equal(audit.deviceId,a.deviceId);
  assert.equal(audit.token,undefined);
  assert.equal(audit.actorUid,undefined);
});


test("TV transaction reads use one SDK batch and preserve snapshot ordering", async () => {
  const refs=["school","year","section","profile"];
  let calls=0;
  const result=await readClassTvDocuments({
    getAll:async(...actual)=>{calls++;assert.deepEqual(actual,refs);return actual.map(ref=>({data:()=>ref}));},
    get:async()=>{throw Error("Unexpected independent transactional read");}
  },refs);
  assert.equal(calls,1);assert.deepEqual(result,refs);
});


test("canonical TV access needs no section allowlist and requires an actual adviser", async () => {
  const second = {...scope, sectionId:"section-b"};
  const secondKey=createHash("sha256").update(JSON.stringify([scope.yearId,second.sectionId,"teacher-other"])).digest("hex");
  const current=setup({pilot:"canonical-advisories",overrides:{
    [prefix+"sections/section-b"]:{...second,status:"active",name:"Another advisory"},
    [prefix+"section_advisers/"+secondKey]:{...second,status:"active",teacherUid:"teacher-other",revision:1}
  }});
  await assert.rejects(current.access("teacher",{...second,action:"display_rotate_pin",expectedRevision:0}),denied);
  await assert.rejects(current.access("admin",{...second,action:"display_rotate_pin",expectedRevision:0}),denied);
  const {pin}=await current.access("teacher-other",{...second,action:"display_rotate_pin",expectedRevision:0});
  const device=await current.pair(pin,second);
  assert.equal(device.paired,true);
  assert.equal(await current.feed(device),null,"Device is not valid for another section");
  assert.deepEqual(await current.access("admin",{action:"admin_sections"}),{sections:[{...second,name:"Another advisory"}]});
  await current.access("admin",{...second,action:"admin_display_disable",expectedRevision:1});
  assert.deepEqual(await current.pair(pin,second),{paired:false});
  assert.deepEqual(await current.access("admin",{action:"admin_sections"}),{sections:[]});
  await assert.rejects(current.access("teacher-other",{...second,schoolId:"foreign",action:"display_rotate_pin",expectedRevision:0}),denied);
});

test("canonical discovery is membership and grant scoped; arbitrary locators never create quota records",async()=>{
  const current=setup({pilot:"canonical-advisories",overrides:{
    [prefix+"sections/section-a"]:{...scope,status:"active",name:"Advisory"}
  }});
  assert.deepEqual(await current.access("officer",{action:"officer_sections"}),{sections:[{...scope,name:"Advisory"}]});
  assert.deepEqual(await current.access("student",{action:"officer_sections"}),{sections:[]});
  assert.deepEqual(await current.access("officer",{action:"officer_sections",schoolId:"foreign"}),{sections:[]});
  assert.deepEqual(await current.pair("1234567890",{schoolId:"foreign",sectionId:"random"}),{paired:false});
  assert.deepEqual(await current.pair("1234567890"),{paired:false});
  assert.equal(current.writes.length,0);
  current.rows[officerPath]={...grant,status:"ended"};
  assert.deepEqual(await current.access("officer",{action:"officer_sections"}),{sections:[]});
});


test("active TV renews after a long shutdown without increasing device capacity or writing on every feed",async()=>{
 const current=setup({overrides:canonicalFeedRows(),pilot:"canonical-advisories"});
 const {pin}=await rotate(current);
 const device=await current.pair(pin);
 const day=86400000;
 current.advanceBy(day);
 assert.equal((await current.feed(device)).leaseExpiresAtMs,device.expiresAtMs);
 const before=current.writes.length;
 current.advanceBy(23*day);
 const feed=await current.feed(device);
 assert.equal(feed.leaseExpiresAtMs,Date.UTC(2026,11,10)+54*day);
 assert.equal(current.writes.length,before+3);
 const pool=current.writes.filter(x=>x.path.includes("class_tv_device_pools")).at(-1).row;
 assert.deepEqual(pool.leases,[{deviceId:device.deviceId,expiresAtMs:feed.leaseExpiresAtMs}]);
 assert.equal((await current.feed(device)).leaseExpiresAtMs,feed.leaseExpiresAtMs);
 assert.equal(current.writes.length,before+3);
 await current.access("teacher",{action:"display_device_revoke",expectedRevision:1,deviceId:device.deviceId});
 assert.equal(await current.feed(device),null);
});

test("renewal cannot restore expired, rotated or corrupt device leases",async()=>{
 for(const kind of ["expired","rotated","pool","adviser"]){
  const current=setup({overrides:canonicalFeedRows()});
  const {pin}=await rotate(current);
  const device=await current.pair(pin);
  current.advanceBy((kind==="expired"?30:24)*86400000);
  if(kind==="rotated") await rotate(current,1);
  if(kind==="pool") current.writes.filter(x=>x.path.includes("class_tv_device_pools")).at(-1).row.leases=[];
  if(kind==="adviser") current.rows[adviserPath]={...current.rows[adviserPath],status:"ended"};
  const before=current.writes.length;
  assert.equal(await current.feed(device),null,kind);
  assert.equal(current.writes.length,before);
 }
});


test("active advisory without academic-year dates supports setup, pairing and authorized feed",async()=>{
  const yearPath=prefix+"academic_years/year-a";
  const current=setup({pilot:"canonical-advisories",overrides:{
    [yearPath]:{schoolId:scope.schoolId,status:"active",startDate:null,endDate:null},
    [prefix+"sections/section-a"]:{schoolId:scope.schoolId,status:"active",name:"Advisory"},
    [prefix+"memberships/teacher"]:{schoolId:scope.schoolId,status:"active",roles:["school_admin","teacher"]}
  }});
  assert.equal((await current.access("teacher")).permissions.adviser,true);
  await assert.rejects(current.access("teacher-other"),denied);
  await assert.rejects(current.access("admin",{action:"display_rotate_pin",expectedRevision:0}),denied);
  const {pin}=await current.access("teacher",{action:"display_rotate_pin",expectedRevision:0});
  const device=await current.pair(pin);
  assert.equal(device.paired,true);
  assert.equal((await current.feed(device)).label,"Advisory");
  current.rows[yearPath].endDate="2026-11-30";
  assert.equal(await current.feed(device),null);
  await assert.rejects(current.access("teacher"),denied);
});

test("optional academic-year boundaries still enforce all configured valid dates",async()=>{
  const yearPath=prefix+"academic_years/year-a";
  for(const dates of [{},{startDate:"2026-06-01"},{endDate:"2027-05-30"}]){
    const current=setup({pilot:"canonical-advisories",overrides:{[yearPath]:{schoolId:scope.schoolId,status:"active",...dates}}});
    assert.equal((await current.access("teacher")).permissions.adviser,true);
  }
  for(const dates of [{startDate:"2027-01-01"},{endDate:"2026-11-30"},{startDate:"2026-02-30"},{endDate:"2027-13-01"},{startDate:123},{endDate:""}]){
    const current=setup({pilot:"canonical-advisories",overrides:{[yearPath]:{schoolId:scope.schoolId,status:"active",...dates}}});
    await assert.rejects(current.access("teacher"),denied);
  }
});


test("persistent code is retrieved only by the configuring adviser and pairs without a locator",async()=>{
  const current=setup({pilot:"canonical-advisories"});
  const created=await current.access("teacher",{action:"display_rotate_code",expectedRevision:0});
  assert.match(created.code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(created.pin,undefined);
  assert.equal((await current.access("teacher",{action:"display_access_code"})).code,created.code);
  await assert.rejects(current.access("admin",{action:"display_access_code"}),denied);
  await assert.rejects(current.access("teacher-other",{action:"display_access_code"}),denied);
  await assert.rejects(current.access("officer",{action:"display_access_code"}),denied);
  assert.equal(JSON.stringify(current.rows).includes(created.code),false);
  const index=Object.keys(current.rows).find(p=>p.startsWith("system_private/class_tv_codes/entries/"));
  assert.ok(index);
  assert.equal(current.rows[index].channelType,"classroom");
  assert.equal(current.rows[index].displayMode,"operational_tv");
  const originalIndex={...current.rows[index]};
  const before=current.readPaths.length;
  current.rows[index]={...originalIndex,channelType:"finance",displayMode:"kiosk"};
  assert.deepEqual(await current.pairCode(created.code),{paired:false});
  assert.ok(current.readPaths.slice(before).every(path=>path.startsWith("system_private/")));
  current.rows[index]={...originalIndex,channelId:"wrong-channel"};
  assert.deepEqual(await current.pairCode(created.code),{paired:false});
  current.rows[index]=originalIndex;
  assert.equal(originalIndex.schemaVersion,2);
  assert.equal(originalIndex.codeFormat,"base32_8_v2");
  const paired=await current.pairCode(created.code);
  assert.equal(paired.paired,true);
  assert.equal(paired.schoolId,scope.schoolId);
  assert.equal(paired.channelType,"classroom");
  assert.equal(paired.displayMode,"operational_tv");
  assert.ok(await current.authorize(paired));
  const rotated=await current.access("teacher",{action:"display_rotate_code",expectedRevision:1});
  assert.notEqual(rotated.code,created.code);
  assert.equal(current.rows[index].state,"retired");
  assert.equal(current.rows[index].schoolId,scope.schoolId);
  assert.equal(current.rows[index].retiredEpoch,1);
  assert.equal(current.rows[index].pinEpoch,undefined);
  assert.equal(current.rows[index].sectionId,undefined);
  assert.deepEqual(await current.pairCode(created.code),{paired:false});
  assert.equal(await current.authorize(paired),null);
  assert.equal((await current.pairCode(rotated.code)).paired,true);
  await current.access("teacher",{action:"display_disable",expectedRevision:2});
  assert.deepEqual(await current.pairCode(rotated.code),{paired:false});
  assert.equal(Object.values(current.rows).filter(row=>row.state==="retired").length,2);
});

test("legacy PIN migration retains existing device authorization and returns one stable code",async()=>{
  const current=setup({pilot:"canonical-advisories"});
  const old=await current.access("teacher",{action:"display_rotate_pin",expectedRevision:0});
  const device=await current.pair(old.pin);
  assert.equal(device.paired,true);
  const {code}=await current.access("teacher",{action:"display_access_code"});
  assert.match(code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal((await current.access("teacher",{action:"display_access_code"})).code,code);
  assert.ok(await current.authorize(device));
  assert.equal((await current.pairCode(code)).paired,true);
});

test("unknown code attempts use one bounded private counter and never allocate arbitrary scope records",async()=>{
  const current=setup({pilot:"canonical-advisories"});
  for(let i=0;i<101;i++)assert.deepEqual(await current.pairCode(i%2?String(i).padStart(12,"0"):String(i).padStart(8,"0")),{paired:false});
  assert.equal(current.writes.length,100);
  assert.ok(current.writes.every(w=>w.path==="system_private/class_tv_code_budget"));
});


test("TV attendance is counts only, official overrides provisional and mismatched or closed data is withheld",()=>{
 const date="2026-12-10", base={...scope,date,revision:1};
 const draft={...base,status:"submitted",marks:{"private-person":"present","another-person":"late"},submittedByUid:"private-officer"};
 const official={...base,status:"active",dayType:"instruction",entries:{"private-person":{status:"absent",note:"private note"},"another-person":{status:"unmarked"}}};
 const project=(extra={})=>attendanceSummary({scope,date,draft,expectation:"expected",...extra});
 assert.deepEqual(project(),{state:"provisional",total:2,present:1,late:1,absent:0,excused:0,unmarked:0});
 assert.deepEqual(project({official}),{state:"official",total:2,present:0,late:0,absent:1,excused:0,unmarked:1});
 assert.deepEqual(project({draft:{...draft,schoolId:"other"}}),{state:"unavailable"});
 assert.deepEqual(project({draft:{...draft,date:"2026-12-09"}}),{state:"unavailable"});
 assert.deepEqual(project({expectation:"closed"}),{state:"closed"});
 assert.deepEqual(project({expectation:"closed",official}),{state:"unavailable"});
 assert.deepEqual(project({expectation:"not_expected"}),{state:"not_scheduled"});
 assert.deepEqual(project({draft:null}),{state:"not_recorded"});
});

test("paired feed reads canonical same-day draft and published weekday prayer without leaking identities",async()=>{
 const date="2026-12-10", key=dayId(scope.yearId,scope.sectionId,date);
 const current=setup({overrides:{...canonicalFeedRows(),[prefix+"attendance_drafts/"+key]:{...scope,date,status:"submitted",revision:1,marks:{"private-person":"present"},submittedByUid:"private-officer"},[prefix+"configuration/classroom_prayers"]:{schoolId:scope.schoolId,status:"published",openingByWeekday:{thu:{title:"Fixture prayer",text:"Fixture text",author:"private-author"},fri:{title:"Other day",text:"Not today"}}}}});
 const {pin}=await rotate(current); const device=await current.pair(pin); const result=await current.feed(device);
 assert.equal(result.attendance.state,"provisional"); assert.equal(result.attendance.present,1);
 assert.deepEqual(result.prayers,{opening:{title:"Fixture prayer",text:"Fixture text"}});
 assert.ok(!JSON.stringify(result).includes("private-person")); assert.ok(!JSON.stringify(result).includes("private-officer"));
 assert.deepEqual(publishedPrayers({schoolId:"other",status:"published",closing:{title:"wrong",text:"wrong"}},scope.schoolId,"thu"),{});
 assert.deepEqual(publishedPrayers({schoolId:scope.schoolId,status:"draft",closing:{title:"wrong",text:"wrong"}},scope.schoolId,"thu"),{});
});


test("classroom device cannot resume or release a different channel even with matching scope and token",async()=>{
 const current=setup({overrides:canonicalFeedRows()}); const {pin}=await rotate(current); const device=await current.pair(pin);
 const path=prefix+"class_tv_devices/"+device.deviceId, original={...current.rows[path]};
 assert.equal(original.channelType,"classroom"); assert.equal(original.displayMode,"operational_tv");
 current.rows[path]={...original,channelType:"finance",displayMode:"kiosk"};
 assert.equal(await current.feed(device),null); assert.equal(await current.release(device),null);
 current.rows[path]={...original}; delete current.rows[path].channelType; delete current.rows[path].displayMode;
 assert.ok(await current.feed(device));
 assert.equal(await current.feed(device,{channelType:"clinic",displayMode:"information_tv"}),null);
 assert.ok(await current.release(device));
});


test("previously issued encrypted numeric code remains recoverable and pairable without rotation",async()=>{
 const {createCipheriv,createHmac,randomBytes}=require("node:crypto");
 const {codeKey}=require("../school-class-tv-access-code.js");
 const secret=Buffer.alloc(32,41).toString("base64url"), current=setup({pilot:"canonical-advisories",secret});
 const legacy=await current.access("teacher",{action:"display_rotate_pin",expectedRevision:0});
 const oldDevice=await current.pair(legacy.pin);
 const code="001234567890",lookup=codeKey(secret,code);
 const configPath=Object.keys(current.rows).find(p=>p.startsWith(prefix+"class_tv_display_configs/"));
 const config=current.rows[configPath];
 const key=createHmac("sha256",Buffer.from(secret,"base64url")).update("adminerva-tv-access-code-v1:encryption").digest();
 const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
 cipher.setAAD(Buffer.from(JSON.stringify([scope.schoolId,scope.sectionId,scope.yearId,config.pinEpoch,lookup])));
 const encrypted=Buffer.concat([nonce,cipher.update(code,"ascii"),cipher.final(),cipher.getAuthTag()]).toString("base64url");
 delete config.channelId; delete config.channelType; delete config.displayMode;
 Object.assign(config,{accessCodeKey:lookup,accessCodeCipher:encrypted});
 current.rows["system_private/class_tv_codes/entries/"+lookup]={...scope,pinEpoch:config.pinEpoch};
 assert.equal((await current.access("teacher",{action:"display_access_code"})).code,code);
 assert.ok(await current.authorize(oldDevice));
 assert.equal((await current.pairCode(code)).paired,true);
 assert.equal(config.pinEpoch,1);
});


test("channel catalog supports planned department drafts but never issues access or activates a channel",async()=>{
 const current=setup({pilot:"canonical-advisories"});
 const list={action:"display_channel_catalog"};
 const create={action:"create_display_channel_draft",expectedRevision:0,channelType:"finance",displayMode:"interactive_kiosk",name:"Main Cashier",location:"Finance Office"};
 for(const uid of ["student","teacher","officer","registrar","platform-only"])await assert.rejects(current.channel(uid,list),denied);
 await assert.rejects(current.channel("admin",{...list,schoolId:"foreign"}),denied);
 await assert.rejects(current.channel("admin",create,{email_verified:false}),{code:"unauthenticated"});
 await assert.rejects(current.channel("admin",{...create,enabled:true}),{code:"invalid-argument"});
 await assert.rejects(current.channel("admin",{...create,channelType:"classroom"}),{code:"invalid-argument"});
 assert.equal(current.writes.length,0);
 const catalog=await current.channel("admin",list);
 assert.equal(catalog.activationAvailable,false); assert.equal(catalog.channels.length,0);
 assert.ok(catalog.types.some(row=>row.channelType==="finance"&&row.draftOnly===true));
 const {channel}=await current.channel("admin",create);
 assert.match(channel.channelId,/^[a-f0-9]{32}$/); assert.equal(channel.enabled,false);
 assert.equal(channel.status,"draft");assert.equal(channel.revision,1);
 assert.equal((await current.channel("admin",list)).channels[0].channelId,channel.channelId);
 const update={...create,action:"update_display_channel_draft",channelId:channel.channelId,expectedRevision:1,name:"Cashier kiosk 1"};
 const updated=(await current.channel("admin",update)).channel;
 assert.equal(updated.channelId,channel.channelId);assert.equal(updated.revision,2);assert.equal(updated.name,"Cashier kiosk 1");
 await assert.rejects(current.channel("admin",update),{code:"failed-precondition"});
 await assert.rejects(current.channel("admin",{action:"archive_display_channel_draft",channelId:channel.channelId,expectedRevision:1}),{code:"failed-precondition"});
 await current.channel("admin",{action:"archive_display_channel_draft",channelId:channel.channelId,expectedRevision:2});
 assert.equal((await current.channel("admin",list)).channels.length,0);
 assert.equal(current.rows[prefix+"display_channels/"+channel.channelId].status,"archived");
 assert.ok(current.writes.every(w=>w.path.startsWith(prefix+"display_channel")));
 assert.equal(current.reads().rosterReads,0);
});

test("universal target classifier identifies a typed departmental code but classroom pairing never dispatches it",async()=>{
 const {resolveAccessCodeTarget}=require("../school-display-channels.js");
 const {codeKey}=require("../school-class-tv-access-code.js");
 const current=setup({pilot:"canonical-advisories"}), code="K7M4X9P2",secret=Buffer.alloc(32,41).toString("base64url");
 const entry={schemaVersion:2,codeFormat:"base32_8_v2",channelId:"a".repeat(32),schoolId:scope.schoolId,channelType:"finance",displayMode:"interactive_kiosk",pinEpoch:1,issuedAtMs:Date.UTC(2026,11,10)};
 assert.equal(resolveAccessCodeTarget(entry,code).channelType,"finance");
 assert.equal(resolveAccessCodeTarget({...entry,sectionId:scope.sectionId},code),null);
 assert.equal(resolveAccessCodeTarget({...entry,displayMode:"arbitrary"},code),null);
 assert.equal(resolveAccessCodeTarget({...entry,schemaVersion:3},code),null);
 assert.equal(resolveAccessCodeTarget({...entry,codeFormat:"numeric12_v1"},code),null);
 current.rows["system_private/class_tv_codes/entries/"+codeKey(secret,code)]=entry;
 assert.deepEqual(await current.pairCode(code),{paired:false});
 assert.ok(current.readPaths.every(path=>path.startsWith("system_private/")));
 assert.ok(current.writes.every(w=>w.path==="system_private/class_tv_code_budget"));
});


test("numeric issuance remains compatible during staged release",async()=>{
 const current=setup({pilot:"canonical-advisories",issuanceFormat:"numeric12_v1"});
 const {code}=await current.access("teacher",{action:"display_rotate_code",expectedRevision:0});
 assert.match(code,/^[0-9]{12}$/);
 assert.equal((await current.access("teacher",{action:"display_access_code"})).code,code);
 assert.equal((await current.pairCode(code)).paired,true);
});


test("departmental credential primitives share the code index and bind recovery to the exact school, channel, mode and generation",async()=>{
 const {allocateCode,recoverCode,codeIndexRecord,codeKey,FORMATS}=require("../school-class-tv-access-code.js");
 const {resolveAccessCodeTarget}=require("../school-display-channels.js");
 const secret=Buffer.alloc(32,41).toString("base64url"),now=Date.UTC(2026,11,12);
 const lobby={schoolId:scope.schoolId,channelId:"a".repeat(32),channelType:"lobby",displayMode:"information_tv"};
 const reads=[],db={doc:path=>path},tx={get:async path=>{reads.push(path);return {data:()=>undefined};}};
 const allocated=await allocateCode({db,tx,scope:lobby,epoch:1,secret,format:FORMATS.alphanumeric});
 assert.match(allocated.code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
 assert.equal(allocated.ref,"system_private/class_tv_codes/entries/"+codeKey(secret,allocated.code));
 const row=codeIndexRecord({scope:lobby,epoch:1,format:FORMATS.alphanumeric,now});
 assert.deepEqual(resolveAccessCodeTarget(row,allocated.code),{...lobby,pinEpoch:1,codeFormat:FORMATS.alphanumeric});
 const config={...allocated.fields,pinEpoch:1};
 assert.equal(recoverCode({scope:lobby,config,secret}),allocated.code);
 for(const changed of [{...lobby,schoolId:"other"},{...lobby,channelId:"b".repeat(32)},
   {...lobby,channelType:"finance"},{...lobby,displayMode:"interactive_kiosk"},{...lobby,sectionId:"section-a"},scope]){
   assert.equal(recoverCode({scope:changed,config,secret}),null);
 }
 assert.equal(recoverCode({scope:lobby,config:{...config,pinEpoch:2},secret}),null);
 assert.equal(await allocateCode({db,tx,scope:lobby,epoch:1,secret,format:FORMATS.numeric}),null);
 assert.equal(await allocateCode({db,tx,scope:{...lobby,displayMode:"invalid"},epoch:1,secret,format:FORMATS.alphanumeric}),null);
 assert.ok(reads.every(path=>path.startsWith("system_private/class_tv_codes/entries/")));
 // Allocating a future code does not publish the index or authorize a device.
 const current=setup({pilot:"canonical-advisories"});
 current.rows[allocated.ref]=row;
 assert.deepEqual(await current.pairCode(allocated.code),{paired:false});
 assert.ok(current.readPaths.every(path=>path.startsWith("system_private/")));
});

test("rotation and disabling refuse a code pointer that belongs to another channel",async()=>{
 const current=setup({pilot:"canonical-advisories"});
 await current.access("teacher",{action:"display_rotate_code",expectedRevision:0});
 const path=Object.keys(current.rows).find(p=>p.startsWith("system_private/class_tv_codes/entries/"));
 current.rows[path]={...current.rows[path],schoolId:"other"};
 const before=current.writes.length;
 await assert.rejects(current.access("teacher",{action:"display_rotate_code",expectedRevision:1}),{code:"failed-precondition"});
 await assert.rejects(current.access("teacher",{action:"display_disable",expectedRevision:1}),{code:"failed-precondition"});
 assert.equal(current.rows[path].schoolId,"other");assert.equal(current.writes.length,before);
});


test("permanently retired global code keys block allocation across institutions and never resolve",async()=>{
 const {allocateCode,codeKey,retiredCodeIndexRecord,FORMATS}=require("../school-class-tv-access-code.js");
 const {resolveAccessCodeTarget}=require("../school-display-channels.js");
 const secret=Buffer.alloc(32,41).toString("base64url"), now=Date.UTC(2026,11,12);
 const tombstone=retiredCodeIndexRecord({scope,epoch:1,format:FORMATS.alphanumeric,now});
 assert.equal(tombstone.schoolId,scope.schoolId);
 assert.equal(tombstone.state,"retired");
 assert.equal(tombstone.pinEpoch,undefined);
 assert.equal(resolveAccessCodeTarget(tombstone,"K7M4X9P2"),null);
 const department={schoolId:"other-school",channelId:"b".repeat(32),channelType:"lobby",displayMode:"information_tv"};
 const reads=[],db={doc:path=>path};
 const tx={get:async path=>{reads.push(path);return {exists:true,data:()=>tombstone};}};
 assert.equal(await allocateCode({db,tx,scope:department,epoch:1,secret,format:FORMATS.alphanumeric}),null);
 assert.equal(reads.length,8);
 assert.ok(reads.every(path=>path.startsWith("system_private/class_tv_codes/entries/")));
 let first;
 const retry={get:async path=>{first??=path;return {exists:path===first,data:()=>path===first?tombstone:undefined};}};
 const fresh=await allocateCode({db,tx:retry,scope:department,epoch:1,secret,format:FORMATS.alphanumeric});
 assert.ok(fresh);assert.notEqual(fresh.ref,first);
 const current=setup({pilot:"canonical-advisories"});
 current.rows["system_private/class_tv_codes/entries/"+codeKey(secret,"K7M4X9P2")]=tombstone;
 assert.deepEqual(await current.pairCode("K7M4X9P2"),{paired:false});
 assert.ok(current.readPaths.every(path=>path.startsWith("system_private/")));
});

test("rotation reserves a missing legacy registry pointer rather than allowing future reassignment",async()=>{
 const current=setup({pilot:"canonical-advisories",issuanceFormat:"numeric12_v1"});
 const {code}=await current.access("teacher",{action:"display_rotate_code",expectedRevision:0});
 const path=Object.keys(current.rows).find(p=>p.startsWith("system_private/class_tv_codes/entries/"));
 delete current.rows[path];
 await current.access("teacher",{action:"display_disable",expectedRevision:1});
 assert.equal(current.rows[path].state,"retired");
 assert.equal(current.rows[path].codeFormat,"numeric12_v1");
 assert.deepEqual(await current.pairCode(code),{paired:false});
});


test("lobby activation is disabled by default and requires compatible alphanumeric rollout",async()=>{
 for(const options of [{},{lobbyEnabled:true,issuanceFormat:"numeric12_v1"}]){
   const current=setup({pilot:"canonical-advisories",...options});
   const {channel}=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"lobby",displayMode:"information_tv",name:"Entrance"});
   await assert.rejects(current.channel("admin",{action:"activate_display_channel",channelId:channel.channelId,expectedRevision:1}),{code:"failed-precondition"});
   assert.equal((await current.channel("admin",{action:"display_channel_catalog"})).activationAvailable,false);
   assert.ok(!Object.keys(current.rows).some(path=>path.startsWith("system_private/class_tv_codes/entries/")));
 }
});

test("lobby lifecycle issues and retires globally reserved codes without authorizing classroom or kiosk access",async()=>{
 const current=setup({pilot:"canonical-advisories",lobbyEnabled:true});
 const create={action:"create_display_channel_draft",expectedRevision:0,channelType:"lobby",displayMode:"information_tv",name:"Entrance",location:"Main entrance"};
 const {channel}=await current.channel("admin",create),id=channel.channelId;
 const action=(action,expectedRevision)=>({action,channelId:id,expectedRevision});
 for(const uid of ["student","teacher","officer","registrar","platform-only"])await assert.rejects(current.channel(uid,action("activate_display_channel",1)),denied);
 await assert.rejects(current.channel("admin",{...action("activate_display_channel",1),schoolId:"other-school"}),denied);
 const finance=await current.channel("admin",{...create,channelType:"finance",displayMode:"interactive_kiosk"});
 await assert.rejects(current.channel("admin",{...action("activate_display_channel",1),channelId:finance.channel.channelId}),{code:"failed-precondition"});
 const enabled=await current.channel("admin",action("activate_display_channel",1));
 assert.match(enabled.code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
 assert.equal(enabled.channel.status,"active");assert.equal(enabled.channel.revision,2);assert.equal(enabled.channel.channelId,id);
 const catalog=await current.channel("admin",{action:"display_channel_catalog"});
 assert.equal(catalog.activationAvailable,true);assert.ok(catalog.channels.some(row=>row.channelId===id&&row.enabled));
 assert.ok(!JSON.stringify(catalog).includes(enabled.code));assert.ok(!JSON.stringify(catalog).includes("accessCodeCipher"));
 const {codeKey}=require("../school-class-tv-access-code.js");
 const secret=Buffer.alloc(32,41).toString("base64url"),path="system_private/class_tv_codes/entries/"+codeKey(secret,enabled.code);
 const original={...current.rows[path]};
 assert.equal(original.schoolId,scope.schoolId);assert.equal(original.channelId,id);assert.equal(original.channelType,"lobby");
 assert.equal((await current.channel("admin",action("reveal_display_channel_code",2))).code,enabled.code);
 await assert.rejects(current.channel("admin",action("rotate_display_channel_code",1)),{code:"failed-precondition"});
 assert.deepEqual(await current.pairCode(enabled.code),{paired:false});
 current.rows[path]={...original,schoolId:"foreign"};
 await assert.rejects(current.channel("admin",action("disable_display_channel",2)),{code:"failed-precondition"});
 current.rows[path]=original;
 const rotated=await current.channel("admin",action("rotate_display_channel_code",2));
 assert.notEqual(rotated.code,enabled.code);assert.equal(current.rows[path].state,"retired");
 assert.equal(rotated.channel.revision,3);
 const disabled=await current.channel("admin",action("disable_display_channel",3));
 assert.equal(disabled.channel.status,"disabled");assert.equal(disabled.channel.hasAccessCode,false);
 assert.equal(disabled.channel.channelId,id);
 await assert.rejects(current.channel("admin",action("reveal_display_channel_code",4)),{code:"failed-precondition"});
 const restarted=await current.channel("admin",action("activate_display_channel",4));
 assert.equal(restarted.channel.channelId,id);assert.equal(restarted.channel.revision,5);
 assert.notEqual(restarted.code,enabled.code);assert.notEqual(restarted.code,rotated.code);
 assert.equal(current.rows[prefix+"display_channels/"+id].pinEpoch,3);
 assert.ok(!current.writes.some(w=>w.path.startsWith(prefix+"class_tv_devices/")));
 assert.equal(current.reads().rosterReads,0);
});


test("typed lobby devices reuse the global pairing budget and bounded persistent leases without classroom data",async()=>{
 const current=setup({pilot:"canonical-advisories",lobbyEnabled:true,lobbyDeviceEnabled:true,
   overrides:{"platform_schools/fixture":{state:"active",displayName:"Fixture school"},
     [prefix+"configuration/profile"]:{schoolId:scope.schoolId,officialName:"Fixture institution",shortName:"FI",timezone:"Asia/Manila",privateContact:"never-project"}}});
 const create=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"lobby",displayMode:"information_tv",name:"Main entrance"});
 const id=create.channel.channelId;
 const activated=await current.channel("admin",{action:"activate_display_channel",channelId:id,expectedRevision:1});
 const device=await current.pairCode(activated.code);
 assert.equal(device.paired,true);assert.equal(device.channelId,id);assert.equal(device.schoolId,scope.schoolId);
 assert.equal(device.sectionId,undefined);assert.equal(device.yearId,undefined);
 const input={schoolId:device.schoolId,channelId:id,channelType:device.channelType,displayMode:device.displayMode,deviceId:device.deviceId,token:device.token};
 const before=current.readPaths.length,feed=await current.lobbyFeed(input);
 assert.equal(feed.schoolName,"Fixture institution");assert.equal(feed.schoolShortName,"FI");assert.equal(feed.label,"Main entrance");assert.equal(feed.itemState,"ready");assert.deepEqual(feed.items,[]);
 assert.ok(!JSON.stringify(feed).includes("never-project"));assert.ok(!JSON.stringify(feed).includes(device.token));
 assert.ok(current.readPaths.slice(before).every(path=>path==="platform_schools/fixture"||path.startsWith(prefix+"display_channels/")||path.startsWith(prefix+"class_tv_devices/")||path.startsWith(prefix+"class_tv_device_pools/")||path===prefix+"configuration/profile"||path===prefix+"configuration/branding"));
 const logo={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="};
 current.rows[prefix+"configuration/branding"]={schoolId:scope.schoolId,revision:1,logo,updatedByUid:"private-admin"};
 assert.deepEqual((await current.lobbyFeed(input)).schoolLogo,logo);
 current.rows[prefix+"configuration/branding"].schoolId="foreign";
 assert.equal((await current.lobbyFeed(input)).schoolLogo,null);
 current.rows[prefix+"configuration/branding"]={schoolId:scope.schoolId,revision:2,logo:null};
 assert.equal((await current.lobbyFeed(input)).schoolLogo,null);
 current.rows[prefix+"configuration/profile"].schoolId="foreign";
 assert.equal(await current.lobbyFeed(input),null);
 current.rows[prefix+"configuration/profile"].schoolId=scope.schoolId;
 assert.equal(current.reads().rosterReads,0);
 for(const bad of [{...input,schoolId:"other"},{...input,channelId:"a".repeat(32)},{...input,channelType:"finance"},{...input,displayMode:"interactive_kiosk"},{...input,token:"b".repeat(43)},{...input,sectionId:"section-a",yearId:"year-a"}]){
   assert.equal(await current.lobbyFeed(bad),null);
   assert.equal(await current.lobbyRelease(bad),null);
 }
 const other=await current.pairCode(activated.code),third=await current.pairCode(activated.code);
 assert.ok(other.paired&&third.paired);assert.deepEqual(await current.pairCode(activated.code),{paired:false});
 current.advanceBy(24*24*60*60*1000);
 const renewed=await current.lobbyFeed(input);
 assert.ok(renewed.leaseExpiresAtMs>device.expiresAtMs);
 assert.deepEqual(await current.lobbyRelease(input),{released:true});assert.equal(await current.lobbyFeed(input),null);
 const listed=await current.channel("admin",{action:"display_channel_devices",channelId:id,expectedRevision:2});
 assert.equal(listed.devices.length,2);assert.equal(listed.maxDevices,3);
 assert.ok(listed.devices.every(row=>Object.keys(row).sort().join(",")==="deviceId,expiresAtMs,pairedAtMs"));
 const revoke={action:"revoke_display_channel_device",channelId:id,expectedRevision:2,deviceId:third.deviceId};
 await assert.rejects(current.channel("teacher",revoke),{code:"permission-denied"});
 await assert.rejects(current.channel("admin",{...revoke,schoolId:"foreign"}),{code:"permission-denied"});
 await assert.rejects(current.channel("admin",{...revoke,expectedRevision:1}),{code:"failed-precondition"});
 const revoked=await current.channel("admin",revoke);assert.equal(revoked.devices.length,1);
 assert.equal(await current.lobbyFeed({...input,deviceId:third.deviceId,token:third.token}),null);
 assert.ok(await current.lobbyFeed({...input,deviceId:other.deviceId,token:other.token}));
 const rotated=await current.channel("admin",{action:"rotate_display_channel_code",channelId:id,expectedRevision:2});
 assert.deepEqual(await current.pairCode(activated.code),{paired:false});
 const oldInput={...input,deviceId:other.deviceId,token:other.token};
 assert.equal(await current.lobbyFeed(oldInput),null);
 const fresh=await current.pairCode(rotated.code);assert.ok(fresh.paired);
 const freshInput={...input,deviceId:fresh.deviceId,token:fresh.token};
 current.rows["platform_schools/fixture"].state="suspended";
 assert.equal(await current.lobbyFeed(freshInput),null);
 current.rows["platform_schools/fixture"].state="active";
 await current.channel("admin",{action:"disable_display_channel",channelId:id,expectedRevision:3});
 assert.equal(await current.lobbyFeed(freshInput),null);
 assert.deepEqual(await current.pairCode(rotated.code),{paired:false});
});

test("lobby runtime gate is explicit, shared and independent of new code issuance",()=>{
 const {lobbyRuntimeEnabled}=require("../school-class-tv-policy.js");
 for(const env of [{},{ADMINERVA_CLASS_TV_ENABLED:"true"},{ADMINERVA_TV_LOBBY_ENABLED:"true"},{ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_LOBBY_ENABLED:"TRUE"},{ADMINERVA_CLASS_TV_ENABLED:"false",ADMINERVA_TV_LOBBY_ENABLED:"true"}])assert.equal(lobbyRuntimeEnabled(env),false);
 const enabled={ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_LOBBY_ENABLED:"true"};
 assert.equal(lobbyRuntimeEnabled(enabled),true);
 assert.equal(lobbyRuntimeEnabled({...enabled,ADMINERVA_TV_ALPHANUMERIC_CODES_ENABLED:"false"}),true);
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../index.js"),"utf8");
 assert.match(source,/const classTvCore=\{[^\n]*lobbyEnabled:\(\)=>lobbyRuntimeEnabled\(\),departmentEnabled:\(\)=>departmentRuntimeEnabled\(\),queueEnabled:\(\)=>queueRuntimeEnabled\(\)\}/);
 assert.match(source,/createSchoolClassTvService\(\{\.\.\.classTvCore,resolveRoster:resolveAdvisoryRoster\}\)/);
 for(const factory of ["createClassTvPairingService","createClassTvFeedService","createClassTvReleaseService"])assert.ok(source.includes(factory+"(classTvCore)"));
});


test("lobby announcement projection reads only bounded, live, explicitly public notices from the authorized school",async()=>{
 const {publicDisplayNotices}=require("../school-class-tv-lobby.js");
 const now=Date.UTC(2026,11,10),base={scope:"school",schoolId:"fixture",status:"published",audiences:["public_display"],title:"Open house",body:"Welcome visitors.",publishedAt:{toMillis:()=>now-1},expiresAt:now+5000,scheduledAt:null,notify:false,pinned:false,tickerUntil:null,actorUid:"private"};
 const event={startsAt:now+1000,endsAt:now+6000};
 const rows=[base,{...base,title:"Public event",publicEvent:event},{...base,publicEvent:{...event,endsAt:now+100}},{...base,publicEvent:{...event,privateName:"private"}},{...base,schoolId:"other"},{...base,audiences:["all"]},{...base,audiences:["public_display","teacher"]},{...base,status:"archived"},{...base,status:"scheduled"},{...base,expiresAt:now},{...base,publishedAt:{toMillis:()=>now+1}},{...base,scheduledAt:now+1},{...base,scope:"platform"},{...base,notify:true},{...base,body:"x".repeat(301)}];
 const filters=[];let path,limit;
 const query={where(...f){filters.push(f);return this;},orderBy(...f){assert.deepEqual(f,["expiresAt","asc"]);return this;},limit(n){limit=n;return this;}};
 const items=await publicDisplayNotices({db:{collection(p){path=p;return query;}},tx:{get:async()=>({docs:rows.map(row=>({data:()=>row}))})},scope,now});
 assert.equal(path,"schools/fixture/school_announcements");assert.equal(limit,48);
 assert.deepEqual(filters,[["status","==","published"],["audiences","array-contains-any",["public_display"]],["expiresAt",">",now]]);
 assert.deepEqual(items,[{title:"Open house",body:"Welcome visitors.",visibleUntil:now+5000},{title:"Public event",body:"Welcome visitors.",visibleUntil:now+5000,event}]);
});


test("lobby appearance changes retain stable access code and device lease",async()=>{
 const current=setup({pilot:"canonical-advisories",lobbyEnabled:true,lobbyDeviceEnabled:true,overrides:{"platform_schools/fixture":{state:"active",displayName:"Fixture school"}}});
 const {channel}=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"lobby",displayMode:"information_tv",name:"Entrance"});
 const id=channel.channelId,enabled=await current.channel("admin",{action:"activate_display_channel",channelId:id,expectedRevision:1});
 const device=await current.pairCode(enabled.code);assert.equal(device.paired,true);
 const input={schoolId:device.schoolId,channelId:id,channelType:device.channelType,displayMode:device.displayMode,deviceId:device.deviceId,token:device.token};
 const request={action:"update_display_channel_presentation",channelId:id,expectedRevision:2,presentation:{welcome:"Welcome visitors",theme:"forest",layout:"spotlight",rotationSeconds:20}};
 await assert.rejects(current.channel("teacher",request),{code:"permission-denied"});
 await assert.rejects(current.channel("admin",{...request,expectedRevision:1}),{code:"failed-precondition"});
 await assert.rejects(current.channel("admin",{...request,presentation:{...request.presentation,theme:"arbitrary"}}),{code:"invalid-argument"});
 const saved=await current.channel("admin",request);assert.equal(saved.channel.revision,3);assert.equal(saved.channel.enabled,true);assert.deepEqual(saved.channel.presentation,request.presentation);
 assert.equal((await current.channel("admin",{action:"reveal_display_channel_code",channelId:id,expectedRevision:3})).code,enabled.code);
 const feed=await current.lobbyFeed(input);assert.deepEqual(feed.presentation,request.presentation);assert.equal(feed.leaseExpiresAtMs,device.expiresAtMs);
});


test("institution logo validation rejects arbitrary URLs, metadata and foreign scope",()=>{
 const {schoolLogo,brandingProjection}=require("../school-branding.js");
 const logo={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="};
 assert.deepEqual(schoolLogo(logo),logo);
 assert.equal(schoolLogo({...logo,mime:"image/svg+xml"}),null);
 assert.equal(schoolLogo({...logo,url:"https://example.invalid"}),null);
 assert.equal(schoolLogo({...logo,base64:"A".repeat(22000)}),null);
 const bytes=Buffer.from(logo.base64,"base64");const exif=Buffer.concat([bytes.subarray(0,2),Buffer.from([255,225,0,4,0,0]),bytes.subarray(2)]);
 assert.equal(schoolLogo({...logo,base64:exif.toString("base64")}),null);
 assert.equal(brandingProjection({schoolId:"other",revision:1,logo},"fixture"),null);
 assert.deepEqual(brandingProjection({schoolId:"fixture",revision:1,logo,updatedByUid:"private"},"fixture"),{revision:1,logo});
});


test("public departmental information channels use separate rollout and exact school/type/device scope",async()=>{
 const base={pilot:"canonical-advisories",overrides:{"platform_schools/fixture":{state:"active",displayName:"Fixture school"}}};
 const blocked=setup({...base,lobbyEnabled:true,lobbyDeviceEnabled:true});
 const draft=(channelType,displayMode="information_tv")=>({action:"create_display_channel_draft",expectedRevision:0,channelType,displayMode,name:channelType+" display"});
 const activate=channel=>({action:"activate_display_channel",channelId:channel.channelId,expectedRevision:channel.revision});
 const {channel:finance}=await blocked.channel("admin",draft("finance"));
 await assert.rejects(blocked.channel("admin",activate(finance)),{code:"failed-precondition"});
 const current=setup({...base,departmentEnabled:true,departmentDeviceEnabled:true});
 assert.equal((await current.channel("admin",{action:"display_channel_catalog"})).departmentActivationAvailable,true);
 for(const type of ["lobby","clinic","guidance","custom"]){
   const {channel}=await current.channel("admin",draft(type));
   await assert.rejects(current.channel("admin",activate(channel)),{code:"failed-precondition"});
 }
 for(const mode of ["operational_tv","interactive_kiosk"]){
   const {channel}=await current.channel("admin",draft("finance",mode));
   await assert.rejects(current.channel("admin",activate(channel)),{code:"failed-precondition"});
 }
 for(const type of ["faculty","registrar","finance","canteen","library","school_store","school_admin"]){
   const {channel}=await current.channel("admin",draft(type));
   await assert.rejects(current.channel("teacher",activate(channel)),{code:"permission-denied"});
   const enabled=await current.channel("admin",activate(channel));
   const device=await current.pairCode(enabled.code);assert.equal(device.paired,true);assert.equal(device.channelType,type);
   const input={schoolId:device.schoolId,channelId:channel.channelId,channelType:type,displayMode:device.displayMode,deviceId:device.deviceId,token:device.token};
   const feed=await current.lobbyFeed(input);assert.equal(feed.channelType,type);assert.equal(feed.schoolName,"Fixture school");assert.deepEqual(feed.items,[]);
   assert.equal(await current.lobbyFeed({...input,channelType:type==="finance"?"registrar":"finance"}),null);
   assert.equal(await current.lobbyFeed({...input,schoolId:"other"}),null);
   assert.equal(await current.lobbyFeed({...input,displayMode:"interactive_kiosk"}),null);
   assert.equal(await current.lobbyFeed({...input,sectionId:"section-a"}),null);
   assert.deepEqual(await current.lobbyRelease(input),{released:true});
 }
 assert.equal(current.reads().rosterReads,0);
});

test("department information runtime gate is independently default-off",()=>{
 const {departmentRuntimeEnabled,lobbyRuntimeEnabled}=require("../school-class-tv-policy.js");
 const env={ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED:"true"};
 assert.equal(departmentRuntimeEnabled(env),true);assert.equal(lobbyRuntimeEnabled(env),false);
 for(const bad of [{},{ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED:"true"},{ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_LOBBY_ENABLED:"true"},{...env,ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED:"TRUE"}])assert.equal(departmentRuntimeEnabled(bad),false);
});


test("public service information expires independently of channel credentials and static instructions",async()=>{
 const current=setup({pilot:"canonical-advisories",departmentEnabled:true,departmentDeviceEnabled:true,overrides:{"platform_schools/fixture":{state:"active",displayName:"Fixture school"}}});
 const {channel}=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"finance",displayMode:"information_tv",name:"Cashier"});
 const id=channel.channelId,enabled=await current.channel("admin",{action:"activate_display_channel",channelId:id,expectedRevision:1});
 const device=await current.pairCode(enabled.code);assert.equal(device.paired,true);
 const input={schoolId:device.schoolId,channelId:id,channelType:device.channelType,displayMode:device.displayMode,deviceId:device.deviceId,token:device.token};
 const first=await current.lobbyFeed(input),deadline=first.serverNow+5000;
 const serviceInfo={hours:"Mon–Fri 8 AM–4 PM",instructions:"Proceed to the cashier.",status:"open",statusUntil:deadline};
 const req={action:"update_display_channel_service_info",channelId:id,expectedRevision:2,serviceInfo};
 await assert.rejects(current.channel("teacher",req),{code:"permission-denied"});
 await assert.rejects(current.channel("admin",{...req,expectedRevision:1}),{code:"failed-precondition"});
 for(const bad of [{...serviceInfo,statusUntil:first.serverNow-1},{...serviceInfo,statusUntil:first.serverNow+86400001},{...serviceInfo,studentBalance:100},{...serviceInfo,status:"unknown"},{...serviceInfo,hours:"x".repeat(121)}])await assert.rejects(current.channel("admin",{...req,serviceInfo:bad}),{code:"invalid-argument"});
 const saved=await current.channel("admin",req);assert.deepEqual(saved.channel.serviceInfo,serviceInfo);
 const feed=await current.lobbyFeed(input);assert.deepEqual(feed.serviceInfo,serviceInfo);assert.equal(feed.validUntil,deadline);assert.equal(feed.leaseExpiresAtMs,device.expiresAtMs);
 current.advanceBy(6000);assert.deepEqual((await current.lobbyFeed(input)).serviceInfo,{...serviceInfo,status:"information_only",statusUntil:null});
 assert.equal((await current.channel("admin",{action:"reveal_display_channel_code",channelId:id,expectedRevision:3})).code,enabled.code);
 await current.channel("admin",{...req,expectedRevision:3,serviceInfo:null});assert.equal((await current.lobbyFeed(input)).serviceInfo,null);
});


test("department targeting preserves legacy all-public notices and excludes wrong or invalid destinations",async()=>{
 const {publicDisplayNotices}=require("../school-class-tv-lobby.js"),now=Date.UTC(2026,11,10);
 const base={scope:"school",schoolId:"fixture",status:"published",audiences:["public_display"],title:"Notice",body:"Visitors welcome.",publishedAt:{toMillis:()=>now-1},expiresAt:now+5000,scheduledAt:null,notify:false,pinned:false,tickerUntil:null};
 const rows=[base,...[["all"],["finance"],["registrar"],["finance","registrar"],["all","finance"],[],["clinic"],["finance","finance"]].map((target,i)=>({...base,title:"Target "+i,publicDisplayTargets:target}))];
 const query={where(){return this;},orderBy(){return this;},limit(){return this;}};
 const result=await publicDisplayNotices({db:{collection:()=>query},tx:{get:async()=>({docs:rows.map(row=>({data:()=>row}))})},scope:{schoolId:"fixture",channelType:"finance"},now});
 assert.deepEqual(result.map(item=>item.title),["Notice","Target 0","Target 1","Target 3"]);
 assert.ok(result.every(item=>!Object.hasOwn(item,"publicDisplayTargets")));
});
test("anonymous queue is default-off, authorized, FIFO, revisioned, expiring and public-safe",async()=>{
 const base={pilot:"canonical-advisories",departmentEnabled:true,departmentDeviceEnabled:true,overrides:{"platform_schools/fixture":{state:"active",displayName:"Fixture school"}}};
 const current=setup({...base,queueEnabled:true}),create=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"finance",displayMode:"information_tv",name:"Cashier"});
 const id=create.channel.channelId,enabled=await current.channel("admin",{action:"activate_display_channel",channelId:id,expectedRevision:1});
 const device=await current.pairCode(enabled.code),input={schoolId:device.schoolId,channelId:id,channelType:device.channelType,displayMode:device.displayMode,deviceId:device.deviceId,token:device.token};
 const req=(action,extra={})=>({action,channelId:id,...extra}),get=async()=>current.channel("admin",req("display_queue_get"));
 const initial=await get(),expiresAtMs=initial.serverNow+60000;
 assert.equal(initial.queue.state,"not_started");assert.equal((await current.lobbyFeed(input)).queue,null);
 await assert.rejects(current.channel("registrar",req("display_queue_get")),{code:"permission-denied"});
 await assert.rejects(current.channel("admin",req("display_queue_open",{expectedRevision:0,expiresAtMs,name:"Private person"})),{code:"invalid-argument"});
 const open=await current.channel("admin",req("display_queue_open",{expectedRevision:0,expiresAtMs}));assert.equal(open.queue.revision,1);
 const one=await current.channel("admin",req("display_queue_issue",{expectedRevision:1}));assert.equal(one.issued,1);
 await assert.rejects(current.channel("admin",req("display_queue_issue",{expectedRevision:1})),{code:"failed-precondition"});
 const two=await current.channel("admin",req("display_queue_issue",{expectedRevision:2}));assert.equal(two.issued,2);
 const called=await current.channel("admin",req("display_queue_next",{expectedRevision:3}));assert.equal(called.queue.current,1);
 const feed=await current.lobbyFeed(input);assert.deepEqual(feed.queue,{current:"Q001",waitingCount:1,expiresAt:expiresAtMs});assert.ok(!Object.hasOwn(feed.queue,"sessionId"));
 await assert.rejects(current.channel("admin",req("display_queue_next",{expectedRevision:4})),{code:"failed-precondition"});
 await current.channel("admin",req("display_queue_finish",{expectedRevision:4}));
 const second=await current.channel("admin",req("display_queue_next",{expectedRevision:5}));assert.equal(second.queue.current,2);
 current.advanceBy(60001);assert.equal((await current.lobbyFeed(input)).queue,null);assert.equal((await get()).queue.state,"expired");
 await assert.rejects(current.channel("admin",req("display_queue_issue",{expectedRevision:6})),{code:"failed-precondition"});
 const closed=await current.channel("admin",req("display_queue_close",{expectedRevision:6}));assert.equal(closed.queue.state,"closed");
 const reopened=await current.channel("admin",req("display_queue_open",{expectedRevision:7,expiresAtMs:initial.serverNow+120000}));assert.equal(reopened.queue.lastTicket,0);
 await current.channel("admin",{action:"disable_display_channel",channelId:id,expectedRevision:2});assert.equal(current.rows[prefix+"display_queues/"+id].state,"closed");
 const {queueRuntimeEnabled}=require("../school-class-tv-policy.js");assert.equal(queueRuntimeEnabled({ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED:"true"}),false);
 assert.equal(queueRuntimeEnabled({ADMINERVA_CLASS_TV_ENABLED:"true",ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED:"true",ADMINERVA_TV_QUEUE_ENABLED:"true"}),true);
 const off=setup(base),draft=await off.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:"finance",displayMode:"information_tv",name:"Cashier"});
 await off.channel("admin",{action:"activate_display_channel",channelId:draft.channel.channelId,expectedRevision:1});
 await assert.rejects(off.channel("admin",{action:"display_queue_get",channelId:draft.channel.channelId}),{code:"failed-precondition"});
});

test("explicit staff display delegation is tenant and department bound, revocable and least privilege",async()=>{
 const personId="finance-person",memberPath=prefix+"memberships/registrar",personPath=prefix+"people/"+personId,appointmentPath=prefix+"staff_appointments/"+personId;
 const current=setup({pilot:"canonical-advisories",departmentEnabled:true,queueEnabled:true,overrides:{
   [memberPath]:{schoolId:"fixture",status:"active",roles:["registrar"],personId},
   [personPath]:{schoolId:"fixture",status:"active",kind:"staff",authUid:"registrar"},
   [appointmentPath]:{schoolId:"fixture",personId,status:"active",classification:"non_teaching",managementLevel:"none",revision:1,displayDepartments:["finance"]}
 }});
 const create=async(type,mode="information_tv",activate=true)=>{
   const {channel}=await current.channel("admin",{action:"create_display_channel_draft",expectedRevision:0,channelType:type,displayMode:mode,name:type});
   if(activate)return (await current.channel("admin",{action:"activate_display_channel",channelId:channel.channelId,expectedRevision:1})).channel;
   return channel;
 };
 const finance=await create("finance"),library=await create("library"),draft=await create("finance","interactive_kiosk",false);
 const req=(action,row,extra={})=>({action,channelId:row.channelId,expectedRevision:row.revision,...extra});
 const list=await current.channel("registrar",{action:"display_channel_catalog"});
 assert.equal(list.access,"department_operator");assert.deepEqual(list.channels.map(x=>x.channelId),[finance.channelId]);
 assert.equal(list.activationAvailable,false);assert.equal(list.departmentActivationAvailable,false);
 const serviceInfo={hours:"Weekdays",instructions:"Use ticket number",status:"information_only",statusUntil:null};
 const saved=await current.channel("registrar",req("update_display_channel_service_info",finance,{serviceInfo}));
 assert.equal(saved.channel.revision,3);
 const appearance={welcome:"Finance Office",theme:"ocean",layout:"board",rotationSeconds:20};
 const styled=await current.channel("registrar",req("update_display_channel_presentation",saved.channel,{presentation:appearance}));
 assert.equal(styled.channel.presentation.welcome,"Finance Office");
 const q=await current.channel("registrar",{action:"display_queue_get",channelId:finance.channelId});
 await current.channel("registrar",{action:"display_queue_open",channelId:finance.channelId,expectedRevision:q.queue.revision,expiresAtMs:q.serverNow+60000});
 const issued=await current.channel("registrar",{action:"display_queue_issue",channelId:finance.channelId,expectedRevision:1});assert.equal(issued.issued,1);
 for(const action of ["reveal_display_channel_code","rotate_display_channel_code","disable_display_channel","display_channel_devices","revoke_display_channel_device","create_display_channel_draft","archive_display_channel_draft","activate_display_channel"])
   await assert.rejects(current.channel("registrar",req(action,styled.channel)),denied);
 for(const target of [library,draft]){
   await assert.rejects(current.channel("registrar",req("update_display_channel_service_info",target,{serviceInfo})),denied);
   await assert.rejects(current.channel("registrar",{action:"display_queue_get",channelId:target.channelId}),denied);
 }
 await assert.rejects(current.channel("registrar",{action:"display_channel_catalog",schoolId:"other-school"}),denied);
 await assert.rejects(current.channel("registrar",{action:"display_channel_catalog",platformMode:"assist"}),denied);
 for(const [path,change] of [[appointmentPath,{status:"ended"}],[appointmentPath,{displayDepartments:["finance","clinic"]}],[appointmentPath,{schoolId:"other-school"}],[memberPath,{status:"inactive"}],[personPath,{authUid:"other"}],[personPath,{kind:"student"}]]){
   const previous=current.rows[path];current.rows[path]={...previous,...change};
   await assert.rejects(current.channel("registrar",{action:"display_channel_catalog"}),denied);
   await assert.rejects(current.channel("registrar",{action:"display_queue_get",channelId:finance.channelId}),denied);
   current.rows[path]=previous;
 }
 current.rows[appointmentPath]={...current.rows[appointmentPath],displayDepartments:[]};
 await assert.rejects(current.channel("registrar",{action:"display_channel_catalog"}),denied);
});

test("classroom school notices require explicit public classroom target and never widen legacy all",async()=>{
 const current=setup({overrides:canonicalFeedRows()}),now=Date.UTC(2026,11,10);
 const base={scope:"school",schoolId:"fixture",status:"published",audiences:["public_display"],title:"School event",body:"Public event.",publishedAt:{toMillis:()=>now-1},expiresAt:now+3000,scheduledAt:null,notify:false,pinned:false,tickerUntil:null};
 for(const [id,extra] of Object.entries({approved:{publicDisplayTargets:["classroom"],publicEvent:{startsAt:now+1000,endsAt:now+4000}},legacy:{},all:{publicDisplayTargets:["all"]},finance:{publicDisplayTargets:["finance"]},internal:{publicDisplayTargets:["classroom"],audiences:["teacher"]},foreign:{schoolId:"other",publicDisplayTargets:["classroom"]},draft:{status:"draft",publicDisplayTargets:["classroom"]},malformed:{publicDisplayTargets:["all","classroom"]}}))
   current.rows[prefix+"school_announcements/"+id]={...base,...extra,title:id};
 const {pin}=await rotate(current),device=await current.pair(pin),feed=await current.feed(device);
 assert.equal(feed.schoolNoticeState,"ready");assert.equal(feed.validUntil,now+3000);
 assert.deepEqual(feed.schoolNotices,[{title:"approved",body:"Public event.",visibleUntil:now+3000,event:{startsAt:now+1000,endsAt:now+4000}}]);
 current.advanceBy(3000);assert.deepEqual((await current.feed(device)).schoolNotices,[]);
});


test("classroom device feed health is scoped, bounded and not a lease extension",async()=>{
  const current=setup({overrides:canonicalFeedRows()});
  const {pin}=await rotate(current);
  const device=await current.pair(pin);
  const now=Date.UTC(2026,11,10);
  const path=prefix+"class_tv_devices/"+device.deviceId;
  const list=()=>current.access("teacher",{action:"display_device_list"});
  assert.equal((await list()).devices[0].lastVerifiedFeedAtMs,null);
  const before=current.writes.length;
  assert.ok(await current.feed(device));
  assert.equal(current.writes.length,before+1);
  assert.equal((await list()).devices[0].lastVerifiedFeedAtMs,now);
  const observation={gatewayRelease:"a".repeat(64),shellRelease:"b".repeat(64)};
  current.advanceBy(299999);
  assert.ok(await current.feed(device,{},observation));
  assert.equal(current.writes.length,before+1);
  assert.equal((await list()).devices[0].lastGatewayRelease,undefined);
  current.advanceBy(1);
  const projected=await current.feed(device,{},observation);
  assert.ok(projected);
  assert.equal(projected.lastGatewayRelease,undefined);
  assert.equal(projected.lastReportedShellRelease,undefined);
  assert.equal(current.writes.length,before+2);
  assert.equal(current.rows[path].expiresAtMs,device.expiresAtMs);
  const view=await current.access("admin",{action:"admin_display_view"});
  assert.equal(view.devices[0].lastVerifiedFeedAtMs,now+300000);
  assert.deepEqual(Object.keys(view.devices[0]).sort(),["deviceId","expiresAtMs","lastGatewayRelease","lastReportedShellRelease","lastVerifiedFeedAtMs","pairedAtMs"]);
  assert.equal(view.devices[0].lastGatewayRelease,observation.gatewayRelease);
  assert.equal(view.devices[0].lastReportedShellRelease,observation.shellRelease);
  current.advanceBy(300000);
  assert.ok(await current.feed(device,{}, {gatewayRelease:"invalid",shellRelease:"b".repeat(64)}));
  assert.equal((await list()).devices[0].lastGatewayRelease,undefined);
  assert.equal((await list()).devices[0].lastReportedShellRelease,undefined);
  await assert.rejects(current.access("officer",{action:"display_device_list"}),denied);
  await current.access("teacher",{action:"display_device_revoke",expectedRevision:1,deviceId:device.deviceId});
  const after=current.writes.length;
  assert.equal(await current.feed(device),null);
  assert.equal(current.writes.length,after);
});


test("configuring adviser can change classroom appearance without rotating devices or code",async()=>{
  const current=setup({overrides:canonicalFeedRows()});
  const {pin}=await rotate(current);
  const device=await current.pair(pin);
  const action={action:"display_classroom_theme",expectedRevision:1,theme:"forest",layout:"timetable",effects:true,readingSize:"large",showAttendance:false,posterSeconds:45};
  for(const uid of ["admin","officer","teacher-other"])await assert.rejects(current.access(uid,action),denied);
  await assert.rejects(current.access("teacher",{...action,theme:"<script>"}),{code:"invalid-argument"});
  await assert.rejects(current.access("teacher",{...action,layout:"arbitrary"}),{code:"invalid-argument"});
  await assert.rejects(current.access("teacher",{...action,effects:"true"}),{code:"invalid-argument"});
  await assert.rejects(current.access("teacher",{...action,readingSize:"arbitrary"}),{code:"invalid-argument"});
  await assert.rejects(current.access("teacher",{...action,showAttendance:"false"}),{code:"invalid-argument"});
  for(const posterSeconds of [1,61,"30",null])await assert.rejects(current.access("teacher",{...action,posterSeconds}),{code:"invalid-argument"});
  await assert.rejects(current.access("teacher",{...action,expectedRevision:0}),{code:"failed-precondition"});
  const result=await current.access("teacher",action);
  assert.equal(result.classroomTheme,"forest");assert.equal(result.revision,2);
  assert.equal(result.classroomLayout,"timetable");assert.equal(result.classroomEffects,true);assert.equal(result.classroomReadingSize,"large");
  assert.equal((await current.access("teacher",{...action,expectedRevision:2})).revision,2);
  const feed=await current.feed(device);
  assert.equal(feed.classroomTheme,"forest");assert.equal(feed.leaseExpiresAtMs,device.expiresAtMs);
  assert.equal(feed.classroomLayout,"timetable");assert.equal(feed.classroomEffects,true);assert.equal(feed.classroomReadingSize,"large");
  assert.equal(feed.classroomShowAttendance,false);assert.equal(feed.classroomPosterSeconds,45);
  assert.ok(["closed","unavailable"].includes(feed.attendance.state));
  assert.deepEqual(Object.keys(feed.attendance),["state"]);
  assert.equal((await current.pair(pin)).paired,true);
  assert.equal((await current.access("admin",{action:"admin_display_view"})).classroomTheme,"forest");
  const {posterSeconds:_oldClient,...olderAction}=action;
  const bulletin=await current.access("teacher",{...olderAction,expectedRevision:2,layout:"bulletin"});
  assert.equal(bulletin.classroomPosterSeconds,45);
  assert.equal(bulletin.classroomLayout,"bulletin");assert.equal(bulletin.revision,3);
  assert.equal((await current.feed(device)).classroomLayout,"bulletin");
  assert.equal((await rotate(current,3)).revision,4);
  assert.equal(await current.feed(device),null);
  const retained=await current.access("teacher",{action:"display_settings"});
  assert.equal(retained.classroomTheme,"forest");assert.equal(retained.classroomLayout,"bulletin");assert.equal(retained.classroomEffects,true);assert.equal(retained.classroomReadingSize,"large");assert.equal(retained.classroomShowAttendance,false);assert.equal(retained.classroomPosterSeconds,45);
});


test("school prayer variants use only the verified grade and published school",()=>{
 const p=(title)=>({title,text:"Fixture text"});
 const row={schoolId:"fixture",status:"published",revision:1,policy:{schoolId:"fixture",domain:"classroom_prayers",applicability:"school",state:"active",version:1,sourceReference:"Fixture reference",reviewerUid:"reviewer",reason:"Approved fixture",approvedAtMs:1,effectiveFromMs:2,effectiveUntilMs:null},openingByWeekday:{mon:p("Monday"),fri:p("Friday")},closing:p("Legacy"),closingByGradeLevel:{"2":p("Young"),"12":p("Senior")},lastPeriodByGradeLevel:{"2":p("End young"),"12":p("Senior")},angelus:p("Angelus")};
 assert.equal(publishedPrayers(row,"fixture","mon","12").closing.title,"Senior");
 assert.equal(publishedPrayers(row,"fixture","fri","2").lastPeriod.title,"End young");
 assert.equal(publishedPrayers(row,"fixture","mon","unknown").closing,undefined);
 assert.equal(publishedPrayers(row,"fixture","mon","constructor").closing,undefined);
 assert.equal(publishedPrayers(row,"fixture","sun","2").opening,undefined);
 assert.equal(publishedPrayers(row,"fixture","mon","2").angelus.title,"Angelus");
 assert.deepEqual(publishedPrayers(row,"other","mon","12"),{});
 assert.deepEqual(publishedPrayers({...row,status:"draft"},"fixture","mon","12"),{});
 for(const policy of [undefined,{...row.policy,state:"draft"},{...row.policy,schoolId:"other"},{...row.policy,version:2},{...row.policy,effectiveFromMs:100},{...row.policy,effectiveUntilMs:20},{...row.policy,reviewerUid:""}])assert.deepEqual(publishedPrayers({...row,policy},"fixture","mon","12",50),{});
 assert.equal(publishedPrayers({...row,policy:{...row.policy,effectiveFromMs:50}},"fixture","mon","12",50).closing.title,"Senior");
 assert.equal(publishedPrayers({schoolId:"fixture",status:"published",closing:p("Legacy")},"fixture","mon").closing.title,"Legacy");
});


test("classroom branding uses only the canonical school-owned public logo and identity",async()=>{
 const logo={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="};
 const current=setup({overrides:canonicalFeedRows()});
 const profile=prefix+"configuration/profile",branding=prefix+"configuration/branding";
 current.rows[profile]={schoolId:scope.schoolId,officialName:"Fixture school",shortName:"FS",privateContact:"not projected"};
 current.rows[branding]={schoolId:scope.schoolId,revision:1,logo,updatedByUid:"private-admin"};
 const {pin}=await rotate(current),device=await current.pair(pin);
 let feed=await current.feed(device);
 assert.equal(feed.schoolName,"FS");assert.deepEqual(feed.schoolLogo,logo);
 assert.ok(!JSON.stringify(feed).includes("private-admin"));assert.ok(!JSON.stringify(feed).includes("privateContact"));
 current.rows[branding].schoolId="foreign";current.rows[profile].schoolId="foreign";
 feed=await current.feed(device);assert.equal(feed.schoolLogo,undefined);assert.equal(feed.schoolName,undefined);
 current.rows[branding]={schoolId:scope.schoolId,revision:2,logo:{url:"https://example.invalid"}};
 assert.equal((await current.feed(device)).schoolLogo,undefined);
 current.rows[branding]={schoolId:scope.schoolId,revision:3,logo:null};
 assert.equal((await current.feed(device)).schoolLogo,undefined);
});


test("scheduled notice timezone is scoped to the verified school and checked on approval",async()=>{
 const current=setup();const path=prefix+"configuration/profile";
 current.rows[path]={schoolId:scope.schoolId,timezone:"Asia/Manila",privateContact:"not projected"};
 await current.access("officer",contentDraft);
 const list=await current.access("teacher",{action:"content_list"});
 assert.equal(list.schoolTimeZone,"Asia/Manila");assert.equal(list.privateContact,undefined);
 const scheduled={...publish,visibleFrom:start+1000,expectedSchoolTimeZone:"Asia/Manila"};
 current.rows[path].timezone="Asia/Tokyo";
 const before=current.writes.length;
 await assert.rejects(current.access("teacher",scheduled),{code:"failed-precondition"});
 assert.equal(current.writes.length,before);
 current.rows[path].schoolId="other";
 assert.equal((await current.access("teacher",{action:"content_list"})).schoolTimeZone,undefined);
 await assert.rejects(current.access("teacher",scheduled),{code:"failed-precondition"});
 current.rows[path]={schoolId:scope.schoolId,timezone:"Asia/Manila"};
 assert.equal((await current.access("teacher",scheduled)).status,"published");
});


test("school display media intake accepts bounded baseline JPEG and rejects unsafe structure",()=>{
 const {posterImage,MAX_BYTES}=require("../school-display-media.js");
 const image={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="},parsed=posterImage(image);
 assert.ok(parsed);assert.equal(parsed.width,32);assert.equal(parsed.height,32);
 assert.match(parsed.assetId,/^[a-f0-9]{64}$/);
 assert.equal(posterImage({...image,mime:"image/svg+xml"}),null);
 assert.equal(posterImage({...image,url:"https://example.invalid"}),null);
 assert.equal(posterImage({...image,base64:Buffer.alloc(MAX_BYTES+1).toString("base64")}),null);
 const bytes=Buffer.from(image.base64,"base64");
 const exif=Buffer.concat([bytes.subarray(0,2),Buffer.from([255,225,0,4,0,0]),bytes.subarray(2)]);
 assert.equal(posterImage({...image,base64:exif.toString("base64")}),null);
 const trailing=Buffer.concat([bytes,Buffer.from([1,2,255,217])]);
 assert.equal(posterImage({...image,base64:trailing.toString("base64")}),null);
 const tooWide=Buffer.from(bytes),sof=tooWide.indexOf(Buffer.from([255,192]));
 assert.ok(sof>0);tooWide.writeUInt16BE(1921,sof+7);
 assert.equal(posterImage({...image,base64:tooWide.toString("base64")}),null);
});

test("school media registry retains immutable drafts and requires exact review revisions",async()=>{
 const {manageSchoolDisplayMedia,posterImage,sanitizePoster}=require("../school-display-media.js");
 const jpeg=require("jpeg-js");
 const image={mime:"image/jpeg",base64:jpeg.encode({width:32,height:32,data:Buffer.alloc(32*32*4,200)},85).data.toString("base64")};
 const rows=new Map(),writes=[];
 const db={doc:path=>path,collection:path=>({doc:()=>path+"/audit-"+writes.length})};
 const tx={get:async path=>({data:()=>rows.get(path)}),set:(path,row)=>{writes.push(path);rows.set(path,row);},create:(path,row)=>{assert.ok(!rows.has(path));writes.push(path);rows.set(path,row);}};
 const invoke=(input,schoolId="fixture")=>manageSchoolDisplayMedia({db,tx,schoolId,uid:"school-admin",input,now:1000});
 assert.deepEqual(await invoke({action:"display_media_list"}),{schoolId:"fixture",revision:0,assets:[],limit:30});
 const draft=await invoke({action:"display_media_create",expectedRevision:0,title:"Poster",image});
 assert.equal(draft.asset.status,"draft");assert.equal(draft.revision,1);
 const assetId=draft.asset.assetId;
 assert.equal((await invoke({action:"display_media_list"})).assets[0].image,undefined);
 const stored=(await invoke({action:"display_media_get",assetId})).image;
 assert.equal(posterImage(stored).assetId,assetId);
 assert.equal((await sanitizePoster(image)).assetId,assetId);
 assert.equal((await invoke({action:"display_media_list"},"other")).assets.length,0);
 await assert.rejects(invoke({action:"display_media_get",assetId},"other"),{code:"not-found"});
 await assert.rejects(invoke({action:"display_media_create",expectedRevision:1,title:"Duplicate",image}),{code:"already-exists"});
 await assert.rejects(invoke({action:"display_media_review",expectedRevision:0,assetId,screenSafe:true}),{code:"failed-precondition"});
 await assert.rejects(invoke({action:"display_media_review",expectedRevision:1,assetId,screenSafe:false}),{code:"failed-precondition"});
 const path="schools/fixture/display_media_bytes/"+assetId,blob=rows.get(path);
 rows.set(path,{...blob,schoolId:"other"});
 await assert.rejects(invoke({action:"display_media_review",expectedRevision:1,assetId,screenSafe:true}),{code:"failed-precondition"});
 rows.set(path,{...blob,sanitizer:"unknown"});
 await assert.rejects(invoke({action:"display_media_review",expectedRevision:1,assetId,screenSafe:true}),{code:"failed-precondition"});
 rows.set(path,blob);
 const review=await invoke({action:"display_media_review",expectedRevision:1,assetId,screenSafe:true});
 assert.equal(review.asset.status,"reviewed");assert.equal(review.revision,2);
 assert.equal((await invoke({action:"display_media_retire",expectedRevision:2,assetId})).asset.status,"retired");
 assert.deepEqual(rows.get(path),blob);
 await assert.rejects(invoke({action:"display_media_review",expectedRevision:3,assetId,screenSafe:true}),{code:"failed-precondition"});
});


test("trusted poster sanitizer decodes and re-encodes bounded images and rejects truncated scan",async()=>{
 const jpeg=require("jpeg-js"),{posterImage,sanitizePoster}=require("../school-display-media.js");
 const bytes=jpeg.encode({width:64,height:64,data:Buffer.alloc(64*64*4,180)},90).data;
 const image={mime:"image/jpeg",base64:bytes.toString("base64")};
 const cleaned=await sanitizePoster(image);
 assert.ok(cleaned);assert.equal(cleaned.width,64);assert.equal(cleaned.height,64);
 assert.equal(jpeg.decode(Buffer.from(cleaned.base64,"base64"),{tolerantDecoding:false}).width,64);
 const scan=bytes.indexOf(Buffer.from([255,218])),start=scan+2+bytes.readUInt16BE(scan+2);
 const truncated=Buffer.concat([bytes.subarray(0,start+1),Buffer.from([255,217])]);
 const bad={mime:"image/jpeg",base64:truncated.toString("base64")};
 assert.ok(posterImage(bad));assert.equal(await sanitizePoster(bad),null);
});


test("reviewed poster attachments use exact school asset and notice revision without exposing bytes to TV",async()=>{
 const {sanitizePoster,mediaPublicationEnabled}=require("../school-display-media.js"),jpeg=require("jpeg-js");
 const env={ADMINERVA_TV_MEDIA_ENABLED:"true",ADMINERVA_TV_MEDIA_PUBLICATION_ENABLED:"true"};
 assert.equal(mediaPublicationEnabled({}),false);assert.equal(mediaPublicationEnabled({ADMINERVA_TV_MEDIA_ENABLED:"true"}),false);
 const parsed=await sanitizePoster({mime:"image/jpeg",base64:jpeg.encode({width:32,height:32,data:Buffer.alloc(32*32*4,128)},85).data.toString("base64")});
 assert.ok(parsed);
 const {assetId,byteLength,width,height}=parsed;
 const asset={assetId,title:"School poster",status:"reviewed",byteLength,width,height};
 const registryPath=prefix+"configuration/display_media",blobPath=prefix+"display_media_bytes/"+assetId;
 const current=setup({overrides:{...canonicalFeedRows(),[registryPath]:{schoolId:scope.schoolId,revision:1,assets:[asset]},[blobPath]:{schoolId:scope.schoolId,assetId,sanitizer:"jpeg-js-0.4.4-v1",image:{mime:parsed.mime,base64:parsed.base64}}}});
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 try{
   delete process.env.ADMINERVA_TV_MEDIA_ENABLED;delete process.env.ADMINERVA_TV_MEDIA_PUBLICATION_ENABLED;
   await assert.rejects(current.access("teacher",{...contentDraft,mediaAssetId:assetId}),denied);
   Object.assign(process.env,env);
   const catalog=await current.access("teacher",{action:"content_list"});
   assert.deepEqual(catalog.mediaCatalog,[asset]);assert.equal(catalog.mediaCatalog[0].image,undefined);
   assert.equal((await current.access("officer",{action:"content_list"})).mediaCatalog,undefined);
   await assert.rejects(current.access("officer",{action:"content_media_preview",mediaAssetId:assetId}),denied);
   await assert.rejects(current.access("officer",{...contentDraft,mediaAssetId:assetId}),denied);
   const preview=await current.access("teacher",{action:"content_media_preview",mediaAssetId:assetId});
   assert.equal(preview.image.base64,parsed.base64);
   const blob=current.rows[blobPath];current.rows[blobPath]={...blob,schoolId:"foreign"};
   await assert.rejects(current.access("teacher",{...contentDraft,mediaAssetId:assetId}),{code:"failed-precondition"});
   current.rows[blobPath]=blob;
   await current.access("teacher",{...contentDraft,mediaAssetId:assetId});
   const recoveryDraft={...contentDraft,itemId:"poster-recovery",title:"Recovery text-only notice"};
   await current.access("teacher",{...recoveryDraft,mediaAssetId:assetId});
   delete process.env.ADMINERVA_TV_MEDIA_PUBLICATION_ENABLED;
   await assert.rejects(current.access("teacher",{...recoveryDraft,expectedRevision:1,mediaAssetId:assetId}),denied);
   await assert.rejects(current.access("officer",{...recoveryDraft,expectedRevision:1,mediaAssetId:null}),denied);
   const disabledList=await current.access("teacher",{action:"content_list"});
   assert.equal(disabledList.mediaCatalog,undefined);
   assert.equal(disabledList.items.find(x=>x.itemId===recoveryDraft.itemId).mediaAssetId,assetId);
   await current.access("teacher",{...recoveryDraft,expectedRevision:1,mediaAssetId:null});
   const recovered=await current.access("teacher",{action:"content_list"});
   assert.equal(recovered.items.find(x=>x.itemId===recoveryDraft.itemId).mediaAssetId,undefined);
   await current.access("teacher",{...publish,itemId:recoveryDraft.itemId,expectedRevision:2});
   Object.assign(process.env,env);
   await assert.rejects(current.access("teacher",publish),{code:"failed-precondition"});
   await assert.rejects(current.access("teacher",{...publish,expectedMediaAssetId:"a".repeat(64)}),{code:"failed-precondition"});
   current.rows[registryPath]={schoolId:scope.schoolId,revision:2,assets:[{...asset,status:"retired"}]};
   await assert.rejects(current.access("teacher",{...publish,expectedMediaAssetId:assetId}),{code:"failed-precondition"});
   current.rows[registryPath]={schoolId:scope.schoolId,revision:1,assets:[asset]};
   await current.access("teacher",{...publish,expectedMediaAssetId:assetId});
   const {pin}=await rotate(current),device=await current.pair(pin);
   const feed=await current.feed(device);
   assert.ok(feed.items.some(row=>row.title===contentDraft.title));
   assert.ok(!JSON.stringify(feed).includes(assetId));assert.ok(!JSON.stringify(feed).includes(parsed.base64));
   await current.access("teacher",{action:"content_withdraw",itemId:contentDraft.itemId,expectedRevision:2});
   const record=Object.values(current.rows).find(x=>x.itemId===contentDraft.itemId&&x.status==="withdrawn");
   assert.equal(record.mediaAssetId,assetId);
   assert.ok(!(await current.feed(device)).items.some(row=>row.title===contentDraft.title));
 }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});


test("private poster delivery rechecks exact publication, live device pool and reviewed bytes without writes",async()=>{
 const {sanitizePoster}=require("../school-display-media.js"),jpeg=require("jpeg-js");
 const flags={ADMINERVA_TV_MEDIA_ENABLED:"true",ADMINERVA_TV_MEDIA_PUBLICATION_ENABLED:"true",ADMINERVA_TV_MEDIA_DELIVERY_ENABLED:"true"};
 assert.equal(mediaDeliveryEnabled({}),false);assert.equal(mediaDeliveryEnabled({...flags,ADMINERVA_TV_MEDIA_DELIVERY_ENABLED:"false"}),false);assert.equal(mediaDeliveryEnabled(flags),true);
 const image=await sanitizePoster({mime:"image/jpeg",base64:jpeg.encode({width:32,height:32,data:Buffer.alloc(32*32*4,128)},85).data.toString("base64")});
 assert.ok(image);const {assetId,byteLength,width,height}=image;
 const asset={assetId,title:"Fixture poster",status:"reviewed",byteLength,width,height};
 const registryPath=prefix+"configuration/display_media",blobPath=prefix+"display_media_bytes/"+assetId;
 const scopeId=createHash("sha256").update(JSON.stringify([scope.yearId,scope.sectionId])).digest("hex");
 const itemId="poster",publicationPath=prefix+"class_tv_publications/"+scopeId+"_"+itemId,time=Date.UTC(2026,11,10);
 const row={...scope,scopeId,itemId,revision:2,kind:"announcement",status:"published",audience:"class-display",title:"Poster",mediaAssetId:assetId,visibleFrom:time-1000,visibleUntil:time+20000};
 const registry={schoolId:scope.schoolId,revision:1,assets:[asset]},blob={schoolId:scope.schoolId,assetId,sanitizer:"jpeg-js-0.4.4-v1",image:{mime:image.mime,base64:image.base64}};
 const current=setup({feedMediaEnabled:true,overrides:{...canonicalFeedRows(),[registryPath]:registry,[blobPath]:blob,[publicationPath]:row}});
 const {pin}=await rotate(current),paired=await current.pair(pin);
 const input={deviceId:paired.deviceId,token:paired.token,itemId,revision:2,assetId};
 const firstFeed=await current.feed(paired);
 assert.deepEqual(firstFeed.poster,{itemId,revision:2,assetId,title:"Poster",byteLength,width,height,visibleUntil:row.visibleUntil});
 assert.ok(!JSON.stringify(firstFeed).includes(image.base64));
 current.rows[registryPath]={...registry,assets:[{...asset,status:"retired"}]};
 assert.equal((await current.feed(paired)).poster,undefined);
 current.rows[registryPath]=registry;
 const settings=await current.access("teacher",{action:"display_classroom_theme",theme:"midnight",expectedRevision:1,posterSeconds:0});
 assert.equal(settings.classroomPosterSeconds,0);assert.equal((await current.feed(paired)).poster,undefined);
 assert.ok((await current.feed(paired)).items.some(item=>item.title==="Poster"));
 const before=current.writes.length;
 assert.equal(await current.media(input,{},false),null);
 assert.equal(await current.media(input,{sectionId:"foreign"}),null);
 assert.equal(await current.media(input,{token:"a".repeat(43)}),null);
 for(const changed of [{revision:3},{assetId:"a".repeat(64)},{itemId:"missing"}])assert.deepEqual(await current.media(input,changed),{available:false});
 for(const changed of [{status:"withdrawn"},{status:"draft"},{visibleFrom:time+1},{visibleUntil:time},{schoolId:"foreign"},{scopeId:"foreign"}]){
   current.rows[publicationPath]={...row,...changed};assert.deepEqual(await current.media(input),{available:false});
 }
 current.rows[publicationPath]=row;
 current.rows[registryPath]={...registry,assets:[{...asset,status:"retired"}]};assert.deepEqual(await current.media(input),{available:false});
 current.rows[registryPath]=registry;current.rows[blobPath]={...blob,schoolId:"foreign"};assert.deepEqual(await current.media(input),{available:false});
 current.rows[blobPath]=blob;
 const reply=await current.media(input);assert.equal(reply.available,true);assert.equal(reply.assetId,assetId);assert.deepEqual(reply.bytes,Buffer.from(image.base64,"base64"));assert.equal(reply.validUntil,time+20000);
 assert.equal(current.writes.length,before);
 current.advanceBy(20000);assert.deepEqual(await current.media(input),{available:false});
 current.rows[publicationPath]={...row,visibleUntil:time+60000};
 await current.release(paired);assert.equal(await current.media(input),null);
});
