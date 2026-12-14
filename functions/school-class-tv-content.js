"use strict";

const {TenantAccessError} = require("./tenant-access.js");
const {sameScope} = require("./school-class-tv-policy.js");
const {reviewedMediaCatalog,reviewedMediaAsset}=require("./school-display-media.js");
const MEDIA_ID=/^[a-f0-9]{64}$/;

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

async function changeClassTvContent({db, tx, scope, uid, input, now, permissions, scopeId, schoolTimeZone, mediaEnabled=false}) {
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
    const mediaAssetId=input.mediaAssetId===undefined?current?.mediaAssetId??null:input.mediaAssetId;
    // Allow an adviser to remove an existing attachment even during a media shutdown.
    // Explicit null must not grant an officer media-management authority.
    if(input.mediaAssetId!==undefined&&(!permissions.adviser||(!mediaEnabled&&!(input.mediaAssetId===null&&current?.mediaAssetId!==undefined))))deny("permission-denied","Poster attachments are not available.");
    if(mediaAssetId!==null){
      if(!permissions.adviser||!mediaEnabled)deny("failed-precondition","Remove or review the poster attachment first.");
      await reviewedMediaAsset({db,tx,schoolId:scope.schoolId,assetId:mediaAssetId});
    }
    next = {...base,...(mediaAssetId?{mediaAssetId}:{}), kind: input.kind, authorUid: uid, status: "draft",
      title: requireScreenText(input.title, 100, true), body: requireScreenText(input.body ?? "", 300, false)};
  } else if (publish) {
    if (!current || current.status !== "draft" || !TYPES.has(current.kind)) {
      deny("failed-precondition", "Review an unpublished draft first.");
    }
    if(input.expectedSchoolTimeZone!==undefined&&(input.expectedSchoolTimeZone!==schoolTimeZone||input.durationMs!==undefined||input.visibleFrom===undefined))
      deny("failed-precondition","School timezone changed. Refresh and review the display window again.");
    const relative = input.durationMs !== undefined;
    if (relative && (input.visibleFrom !== undefined || input.visibleUntil !== undefined ||
        !Number.isSafeInteger(input.durationMs) || input.durationMs < 1 || input.durationMs > MS_30_DAYS)) {
      deny("invalid-argument", "Choose either a valid display duration or a display window.");
    }
    const visibleFrom = input.visibleFrom ?? now;
    const visibleUntil = relative ? now + input.durationMs : input.visibleUntil;
    if (input.screenSafe !== true || !Number.isSafeInteger(visibleFrom) ||
        !Number.isSafeInteger(visibleUntil) || visibleFrom < now ||
        visibleUntil <= visibleFrom || visibleUntil > now + MS_30_DAYS) {
      deny("invalid-argument", "Confirm the item is safe for the classroom and choose a valid display window.");
    }
    if(current.mediaAssetId!==undefined){
      if(!mediaEnabled||input.expectedMediaAssetId!==current.mediaAssetId)deny("failed-precondition","Review the exact poster attachment before publication.");
      await reviewedMediaAsset({db,tx,schoolId:scope.schoolId,assetId:current.mediaAssetId});
    }else if(input.expectedMediaAssetId!==undefined)deny("failed-precondition","The poster attachment changed.");
    next = {...base,...(current.mediaAssetId?{mediaAssetId:current.mediaAssetId}:{}), kind: current.kind, authorUid: current.authorUid, status: "published",
      title: requireScreenText(current.title, 100, true), body: requireScreenText(current.body ?? "", 300, false),
      audience: "class-display", visibleFrom, visibleUntil};
  } else {
    if (!current || current.status !== "published") deny("failed-precondition", "Only published TV items can be withdrawn.");
    next = {...base,...(typeof current.mediaAssetId==="string"&&MEDIA_ID.test(current.mediaAssetId)?{mediaAssetId:current.mediaAssetId}:{}), kind: current.kind, authorUid: current.authorUid, status: "withdrawn",
      title: current.title, body: current.body};
  }
  tx.set(ref, next);
  tx.create(db.collection(prefix + "class_tv_audit").doc(), {
    ...scope, itemId, action: publish ? "content_published" : withdraw ? "content_withdrawn" : "content_draft_saved",
    actorUid: uid, previousRevision: revision, revision: next.revision, createdAtMs: now,
    ...(next.mediaAssetId?{mediaAssetId:next.mediaAssetId}:{}),...(current?.mediaAssetId&&current.mediaAssetId!==next.mediaAssetId?{previousMediaAssetId:current.mediaAssetId}:{})
  });
  return {itemId, status: next.status, revision: next.revision};
}

function currentClassTvPublications(scopedCollection, now) {
  return scopedCollection.where("status", "==", "published")
    .where("audience", "==", "class-display").where("visibleUntil", ">", now);
}

async function listClassTvContent({db, tx, scope, uid, now, permissions, scopeId, schoolTimeZone, mediaEnabled=false}) {
  const prefix = "schools/" + scope.schoolId + "/";
  const mode = permissions.adviser ? "adviser" : permissions.officer ? "officer" :
    permissions.schoolAdmin ? "school_admin" : null;
  if (!mode) deny("permission-denied", "This Class TV content action is not available to your role.");
  let scoped = db.collection(prefix + "class_tv_publications").where("scopeId", "==", scopeId);
  if (mode === "officer") scoped = scoped.where("authorUid", "==", uid);
  // Expired publications remain in the audit history, not in the working list.
  const [publishedFound, draftsFound] = await Promise.all([
    tx.get(currentClassTvPublications(scoped,now).limit(101)),
    mode === "school_admin" ? Promise.resolve({docs: []}) : tx.get(scoped.where("status", "==", "draft").limit(101))
  ]);
  const documents = [...publishedFound.docs,...draftsFound.docs];
  if (documents.length > 100) deny("resource-exhausted", "Class TV content needs to be paginated before it can be listed.");
  const items = [];
  for (const doc of documents) {
    const row = doc.data();
    if (!sameScope(row, scope) || row.scopeId !== scopeId || typeof row.itemId !== "string" ||
        !ID.test(row.itemId) || doc.id !== scopeId + "_" + row.itemId ||
        !["draft", "published"].includes(row.status) || !TYPES.has(row.kind) ||
        !Number.isSafeInteger(row.updatedAtMs) || !Number.isSafeInteger(row.revision) || row.revision < 1) continue;
    if (mode === "officer" && row.authorUid !== uid) continue;
    const published = row.status === "published";
    if (published && (row.audience !== "class-display" || !Number.isSafeInteger(row.visibleFrom) ||
        !Number.isSafeInteger(row.visibleUntil) || row.visibleUntil <= row.visibleFrom || row.visibleUntil <= now)) continue;
    const live = published && row.visibleFrom <= now && row.visibleUntil > now;
    if (mode === "school_admin" && !live) continue;
    const title = safeListedText(row.title, 100);
    if (!title) continue;
    items.push({
      itemId: row.itemId, kind: row.kind, status: row.status, title,
      body: safeListedText(row.body, 300), revision: row.revision, updatedAtMs: row.updatedAtMs,
      ...(row.status === "published" ? {visibleFrom: row.visibleFrom, visibleUntil: row.visibleUntil, live} : {}),
      ...(mode!=="officer"&&typeof row.mediaAssetId==="string"&&MEDIA_ID.test(row.mediaAssetId)?{mediaAssetId:row.mediaAssetId}:{}),
      canEdit: row.status === "draft" && row.authorUid === uid && mode !== "school_admin",
      canPublish: row.status === "draft" && mode === "adviser",
      canWithdraw: row.status === "published" && mode === "adviser"
    });
  }
  items.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.itemId.localeCompare(b.itemId));
  const catalog=mode==="adviser"&&mediaEnabled?await reviewedMediaCatalog({db,tx,schoolId:scope.schoolId}):null;
  return {items,...(schoolTimeZone?{schoolTimeZone}:{}),...(catalog?{mediaCatalog:catalog}:{})};
}

function safeListedText(value, max) {
  return typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ?
    value.trim() : "";
}

async function previewClassTvMedia({db,tx,scope,input,permissions,mediaEnabled=false}){
 if(!permissions.adviser||!mediaEnabled)deny("permission-denied","Poster previews are not available.");
 const result=await reviewedMediaAsset({db,tx,schoolId:scope.schoolId,assetId:input.mediaAssetId});
 return {schoolId:scope.schoolId,...result};
}
module.exports = {changeClassTvContent, currentClassTvPublications, listClassTvContent, previewClassTvMedia};
