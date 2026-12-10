"use strict";

// Production remains disabled unless the operator configures one exact
// school and academic year with one or two exact sections. Labels do not grant access.
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const KINDS = new Set(["announcement", "reminder", "event"]);
const MAX_ITEMS = 20;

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

function text(value, max) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, max) : "";
}

// Call only with server-loaded canonical scope, schedule rows, and the
// screen-publication collection. Consumer must display returned strings as text.
function displayProjection({scope, pilot, section, schedule = [], publications = [], now}) {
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
  const items = [];
  for (const row of Array.isArray(publications) ? publications.slice(0, 60) : []) {
    if (!sameScope(row, scope) || row.status !== "published" || row.audience !== "class-display" ||
        !KINDS.has(row.kind) || !Number.isSafeInteger(row.visibleFrom) || !Number.isSafeInteger(row.visibleUntil) ||
        row.visibleFrom > now || row.visibleUntil <= now) continue;
    const title = text(row.title, 100);
    if (title) items.push({kind: row.kind, title, body: text(row.body, 300), visibleUntil: row.visibleUntil});
    if (items.length === MAX_ITEMS) break;
  }
  const validUntil = Math.min(now + 30_000, ...items.map(row => row.visibleUntil));
  return {label, validUntil, schedule: slots, items};
}

module.exports = {pilotScope, pilotScopes, sameScope, displayProjection};
