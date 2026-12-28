"use strict";
const {informationTarget,sameInformationScope}=require("./school-display-channel-types.js");

// Canonical mode validates exact identifiers; the service must still verify
// the school, year, section, active adviser and per-device or user authority.
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const KINDS = new Set(["announcement", "reminder", "event"]);
const MAX_ITEMS = 20;
// 0 is text-only; older configurations retain the original 15-second cadence.
const POSTER_ROTATION_SECONDS=Object.freeze([0,15,30,45,60]);
const posterRotationSeconds=value=>POSTER_ROTATION_SECONDS.includes(value)?value:15;

function pilotScope(value) {
  if (typeof value !== "string") return null;
  const parts = value.split("/");
  if (parts.length !== 3 || !parts.every(part => ID.test(part))) return null;
  const [schoolId, sectionId, yearId] = parts;
  return {schoolId, sectionId, yearId};
}

function pilotScopes(value) {
  if (typeof value !== "string") return [];
  const entries = value.split(",");
  if (entries.length > 2) return [];
  const parsed = entries.map(pilotScope);
  const first = parsed[0];
  if (!first || parsed.some(item => !item || item.schoolId !== first.schoolId ||
      item.yearId !== first.yearId)) return [];
  return [...new Map(parsed.map(item => [item.sectionId, item])).values()];
}

function sameScope(record, scope) {
  return Boolean(record && scope && ["schoolId", "sectionId", "yearId"].every(
    key => typeof scope[key] === "string" && ID.test(scope[key]) && record[key] === scope[key]
  ));
}

const CANONICAL_SCOPE_MODE = "canonical-advisories";
// Shared fail-closed runtime gate. New code issuance is independent of existing leases.
function queueRuntimeEnabled(env=process.env){return departmentRuntimeEnabled(env)&&env.ADMINERVA_TV_QUEUE_ENABLED==="true";}
function departmentRuntimeEnabled(env = process.env) {
  return env.ADMINERVA_CLASS_TV_ENABLED === "true" && env.ADMINERVA_TV_DEPARTMENT_INFORMATION_ENABLED === "true";
}
function lobbyRuntimeEnabled(env = process.env) {
  return env.ADMINERVA_CLASS_TV_ENABLED === "true" && env.ADMINERVA_TV_LOBBY_ENABLED === "true";
}
const CLASSROOM_CHANNEL = Object.freeze({channelType:"classroom",displayMode:"operational_tv"});
// Untyped legacy entries exist only in the current classroom code namespace.
function isClassroomChannel(row) {
  return Boolean(row && ((!Object.hasOwn(row,"channelType") && !Object.hasOwn(row,"displayMode")) ||
    (row.channelType===CLASSROOM_CHANNEL.channelType && row.displayMode===CLASSROOM_CHANNEL.displayMode)));
}

function sameDisplayScope(record,scope){
  if(informationTarget(scope))return sameInformationScope(record,scope);
  return isClassroomChannel(record)&&isClassroomChannel(scope)&&sameScope(record,scope);
}

function requestedTvScope(input, mode) {
  if (!sameScope(input, input)) return null;
  const {schoolId, sectionId, yearId} = input;
  const scope = {schoolId, sectionId, yearId};
  return mode === CANONICAL_SCOPE_MODE ? scope :
    pilotScopes(mode).find(entry => sameScope(scope, entry)) || null;
}

function text(value, max) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, max) : "";
}

// Call only with server-loaded canonical scope, schedule rows, and the
// screen-publication collection. Consumer must display returned strings as text.
function displayProjection({scope, pilot, section, schedule = [], publications = [], mediaCatalog=[], mediaRows=[], posterSeconds=15, now}) {
  if (!Array.isArray(pilot) || pilot.length > 2 || !pilot.some(entry => sameScope(scope, entry)) || !sameScope(section, scope) || section.status !== "active" ||
      !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + 30_000)) return null;
  const label = text(section.displayName, 100);
  if (!label) return null;
  const slots = [];
  for (const row of Array.isArray(schedule) ? schedule.slice(0, 60) : []) {
    if (!sameScope(row, scope) || row.status !== "published" || !CLOCK.test(row.startTime) ||
        !CLOCK.test(row.endTime) || row.startTime >= row.endTime) continue;
    const subject = text(row.subjectName, 100);
    if (subject) slots.push({startTime: row.startTime, endTime: row.endTime, subject});
  }
  slots.sort((a, b) => a.startTime.localeCompare(b.startTime));
  const items = [],posters=[];
  const reviewed=new Map(mediaCatalog.filter(a=>a?.status==="reviewed").map(a=>[a.assetId,a]));
  for (const row of Array.isArray(publications) ? publications.slice(0, 60) : []) {
    if (!sameScope(row, scope) || row.status !== "published" || row.audience !== "class-display" ||
        !KINDS.has(row.kind) || !Number.isSafeInteger(row.visibleFrom) || !Number.isSafeInteger(row.visibleUntil) ||
        row.visibleFrom > now || row.visibleUntil <= now) continue;
    const title = text(row.title, 100);
    if (title) {
      items.push({kind: row.kind, title, body: text(row.body, 300), visibleUntil: row.visibleUntil});
      const asset=reviewed.get(row.mediaAssetId);
      if(asset&&mediaRows.some(candidate=>candidate.itemId===row.itemId&&candidate.revision===row.revision&&candidate.mediaAssetId===row.mediaAssetId&&sameScope(candidate,scope))&&
         typeof row.itemId==="string"&&ID.test(row.itemId)&&Number.isSafeInteger(row.revision)&&row.revision>0&&
         typeof asset.assetId==="string"&&/^[a-f0-9]{64}$/.test(asset.assetId)&&Number.isSafeInteger(asset.byteLength)&&asset.byteLength>=4&&asset.byteLength<=128*1024&&
         Number.isSafeInteger(asset.width)&&asset.width>0&&asset.width<=1920&&Number.isSafeInteger(asset.height)&&asset.height>0&&asset.height<=1920&&asset.width*asset.height<=2073600){
        posters.push({itemId:row.itemId,revision:row.revision,assetId:asset.assetId,title,byteLength:asset.byteLength,width:asset.width,height:asset.height,visibleUntil:row.visibleUntil});
      }
    }
    if (items.length === MAX_ITEMS) break;
  }
  const validUntil = Math.min(now + 30_000, ...items.map(row => row.visibleUntil));
  // Stable ordering; select one poster at each verified feed, no extra polling.
  posters.sort((a,b)=>a.itemId.localeCompare(b.itemId));
  const seconds=posterRotationSeconds(posterSeconds);
  const poster=seconds&&posters.length?posters[Math.floor(now/(seconds*1000))%posters.length]:null;
  return {label, validUntil, schedule: slots, items,...(poster?{poster}:{})};
}

module.exports = {POSTER_ROTATION_SECONDS,posterRotationSeconds,pilotScope, pilotScopes, sameScope, displayProjection, CANONICAL_SCOPE_MODE, requestedTvScope, CLASSROOM_CHANNEL, isClassroomChannel, sameDisplayScope, lobbyRuntimeEnabled, departmentRuntimeEnabled, queueRuntimeEnabled};
