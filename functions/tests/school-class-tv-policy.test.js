"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {pilotScope, pilotScopes, displayProjection} = require("../school-class-tv-policy.js");

const scope = pilotScope("mcs-test/section-a/year-a");
const now = 50_000;
const section = {...scope, status: "active", displayName: "Fixture section", studentNames: ["private"]};
const publication = {
  ...scope, status: "published", audience: "class-display", kind: "reminder",
  visibleFrom: now, visibleUntil: now + 5_000, title: "Bring notebooks",
  body: "For the next lesson", authorUid: "private"
};
const slot = {...scope, status: "published", startTime: "07:30", endTime: "08:20",
  subjectName: "Programming", teacherEmail: "private"};
const project = overrides => displayProjection({
  scope, pilot: [scope], section, schedule: [slot], publications: [publication], now, ...overrides
});

test("pilot configuration fails closed and matches exact canonical scope", () => {
  for (const value of [undefined, "", "mcs-test/section-a", "a/b/c,d/e/f", "a/../c", "a/b/c "]) {
    assert.equal(pilotScope(value), null);
  }
  assert.equal(project({pilot: null}), null);
  for (const key of ["schoolId", "sectionId", "yearId"]) {
    assert.equal(project({pilot: [{...scope, [key]: "other"}]}), null);
  }
  assert.equal(project({section: {...section, status: "closed"}}), null);
});

test("projection returns only explicit display fields and limits cache lifetime", () => {
  assert.deepEqual(project(), {
    label: "Fixture section", validUntil: 55_000,
    schedule: [{startTime: "07:30", endTime: "08:20", subject: "Programming"}],
    items: [{kind: "reminder", title: "Bring notebooks", body: "For the next lesson", visibleUntil: 55_000}]
  });
});

test("private, unpublished, expired, future, and cross-scope rows do not project", () => {
  const filtered = project({
    schedule: [{...slot, sectionId: "other"}, {...slot, endTime: "07:00"}],
    publications: [
      {...publication, audience: "individual"}, {...publication, status: "draft"},
      {...publication, visibleUntil: now}, {...publication, visibleFrom: now + 1},
      {...publication, schoolId: "other"}, {...publication, kind: "grade"}
    ]
  });
  assert.deepEqual(filtered, {label: "Fixture section", validUntil: 80_000, schedule: [], items: []});
});

test("permit only one or two exact sections in the same school and year", () => {
  const a = "mcs-test/section-a/year-a", b = "mcs-test/section-b/year-a";
  assert.equal(pilotScopes(a + "," + a).length, 1);
  const two = pilotScopes(a + "," + b);
  assert.equal(two.length, 2);
  assert.ok(project({pilot: two}));
  assert.equal(project({pilot: [two[1]]}), null);
  assert.deepEqual(pilotScopes(a + "," + b + "," + "mcs-test/section-c/year-a"), []);
  assert.deepEqual(pilotScopes(a + ",other/section-b/year-a"), []);
  assert.deepEqual(pilotScopes(a + ",mcs-test/section-b/year-b"), []);
  assert.deepEqual(pilotScopes(a + ",bad"), []);
});


test("class poster selection honors configured rotation and text-only mode",()=>{
  const assetId="a".repeat(64),asset={assetId,status:"reviewed",byteLength:40,width:32,height:32};
  const rows=["alpha","beta"].map(itemId=>({...publication,itemId,revision:2,mediaAssetId:assetId,visibleFrom:0,visibleUntil:200000}));
  const input={publications:rows,mediaRows:rows,mediaCatalog:[asset]};
  assert.equal(project({...input,now:1000,posterSeconds:30}).poster.itemId,"alpha");
  assert.equal(project({...input,now:31000,posterSeconds:30}).poster.itemId,"beta");
  assert.equal(project({...input,now:61000,posterSeconds:30}).poster.itemId,"alpha");
  assert.equal(project({...input,now:1000,posterSeconds:0}).poster,undefined);
  assert.equal(project({...input,now:1000,posterSeconds:0}).items.length,2);
});
