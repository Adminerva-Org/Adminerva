"use strict";

const {TenantAccessError} = require("./tenant-access.js");
const {sameScope} = require("./school-class-tv-policy.js");

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const TYPES = new Set(["announcement", "event", "reminder"]);
const STATES = new Set(["draft", "published", "withdrawn"]);
const MS_30_DAYS = 30 * 86_400_000;
const deny = (code, message) => { throw new TenantAccessError(code, message); };

function requireScreenText(value, max, required) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f-\u009f]/.test(value) ||
      (required && !value.trim())) deny("invalid-argument", "Enter plain, classroom-safe display text.");
  return value.trim();
}

async function changeClassTvContent({db, tx, scope, uid, input, now, permissions, scopeId}) {
  const publish = input.action === "content_publish";
  const withdraw = input.action === "content_withdraw";
  const draft = input.action === "content_draft";
  if ((publish || withdraw) ? !permissions.adviser : !draft || !(permissions.adviser || permissions.officer)) {
    deny("permission-denied", "This Class TV content action is not available to your role.");
  }
  const {itemId, expectedRevision} = input;
  if (typeof itemId !== "string" || !ID.test(itemId) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    deny("invalid-argument", "Choose a valid TV item and reviewed revision.");
  }
  const prefix = "schools/" + scope.schoolId + "/";
  const ref = db.doc(prefix + "class_tv_publications/" + scopeId + "_" + itemId);
  const current = (await tx.get(ref)).data();
  if (current && (!sameScope(current, scope) || current.scopeId !== scopeId || current.itemId !== itemId ||
      !Number.isSafeInteger(current.revision) || current.revision < 1 || !STATES.has(current.status) ||
      typeof current.authorUid !== "string" || !current.authorUid)) {
    deny("failed-precondition", "This item requires review.");
  }
  const revision = current?.revision ?? 0;
  if (revision !== expectedRevision || revision >= Number.MAX_SAFE_INTEGER) {
    deny("failed-precondition", "This item changed. Reload it before saving.");
  }
  const base = {...scope, scopeId, itemId, revision: revision + 1, updatedAtMs: now};
  let next;
  if (draft) {
    if (current && (current.status !== "draft" || current.authorUid !== uid)) {
      deny("permission-denied", "Only the writer can edit their unpublished draft.");
    }
    if (!TYPES.has(input.kind)) deny("invalid-argument", "Choose an announcement, reminder or event.");
    next = {...base, kind: input.kind, authorUid: uid, status: "draft",
      title: requireScreenText(input.title, 100, true), body: requireScreenText(input.body ?? "", 300, false)};
  } else if (publish) {
    if (!current || current.status !== "draft" || !TYPES.has(current.kind)) {
      deny("failed-precondition", "Review an unpublished draft first.");
    }
    const visibleFrom = input.visibleFrom ?? now;
    if (input.screenSafe !== true || !Number.isSafeInteger(visibleFrom) ||
        !Number.isSafeInteger(input.visibleUntil) || visibleFrom < now ||
        input.visibleUntil <= visibleFrom || input.visibleUntil > now + MS_30_DAYS) {
      deny("invalid-argument", "Confirm the item is safe for the classroom and choose a valid display window.");
    }
    next = {...base, kind: current.kind, authorUid: current.authorUid, status: "published",
      title: requireScreenText(current.title, 100, true), body: requireScreenText(current.body ?? "", 300, false),
      audience: "class-display", visibleFrom, visibleUntil: input.visibleUntil};
  } else {
    if (!current || current.status !== "published") deny("failed-precondition", "Only published TV items can be withdrawn.");
    next = {...base, kind: current.kind, authorUid: current.authorUid, status: "withdrawn",
      title: current.title, body: current.body};
  }
  tx.set(ref, next);
  tx.create(db.collection(prefix + "class_tv_audit").doc(), {
    ...scope, itemId, action: publish ? "content_published" : withdraw ? "content_withdrawn" : "content_draft_saved",
    actorUid: uid, previousRevision: revision, revision: next.revision, createdAtMs: now
  });
  return {itemId, status: next.status, revision: next.revision};
}

module.exports = {changeClassTvContent};
