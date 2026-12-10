const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[A-Za-z0-9_-]{22}$/;
const PIN = /^[0-9]{10}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const STATUS = new Set(["ready", "unavailable"]);

export function parseLocator(locator) {
  const parts = typeof locator === "string" ? locator.trim().split("/") : [];
  if (parts.length !== 3 || !parts.every(part => ID.test(part))) return null;
  const [schoolId, sectionId, yearId] = parts;
  return {schoolId, sectionId, yearId};
}

export function pairingInput(locator, pin) {
  const scope = parseLocator(locator);
  return scope && typeof pin === "string" && PIN.test(pin) ? {...scope, pin} : null;
}

export function deviceCredential(scope, reply) {
  if (!scope || !reply || !parseLocator([scope.schoolId, scope.sectionId, scope.yearId].join("/")) ||
      typeof reply.deviceId !== "string" || !DEVICE.test(reply.deviceId) ||
      typeof reply.token !== "string" || !TOKEN.test(reply.token) ||
      !Number.isSafeInteger(reply.expiresAtMs) || reply.expiresAtMs <= 0) return null;
  const {schoolId, sectionId, yearId} = scope;
  return {schoolId, sectionId, yearId, deviceId: reply.deviceId, token: reply.token, expiresAtMs: reply.expiresAtMs};
}

const plain = (value, limit) => typeof value === "string" && value.length <= limit;
export function receivedFeed(reply, elapsedMs) {
  if (!reply || !plain(reply.label, 100) || !reply.label.trim() ||
      !Number.isSafeInteger(reply.serverNow) || !Number.isSafeInteger(reply.validUntil) ||
      reply.validUntil <= reply.serverNow || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      !plain(reply.timeZone, 80) || typeof reply.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(reply.date) ||
      !STATUS.has(reply.itemState) || !STATUS.has(reply.scheduleState) ||
      !Array.isArray(reply.items) || !Array.isArray(reply.schedule) ||
      reply.items.length > 20 || reply.schedule.length > 60) return null;
  try {
    new Intl.DateTimeFormat("en", {timeZone: reply.timeZone}).format(reply.serverNow);
  } catch { return null; }
  const ttlMs = Math.min(30_000, reply.validUntil - reply.serverNow) - elapsedMs;
  if (!(ttlMs > 0)) return null;
  const schedule = [];
  for (const row of reply.schedule) {
    if (!row || typeof row.startTime !== "string" || typeof row.endTime !== "string" ||
        !CLOCK.test(row.startTime) || !CLOCK.test(row.endTime) || row.startTime >= row.endTime ||
        !plain(row.subject, 100)) continue;
    schedule.push({startTime: row.startTime, endTime: row.endTime, subject: row.subject});
  }
  const items = [];
  for (const row of reply.items) {
    if (!row || !["announcement", "event", "reminder"].includes(row.kind) ||
        !plain(row.title, 100) || !plain(row.body, 300) ||
        !Number.isSafeInteger(row.visibleUntil) || row.visibleUntil < reply.validUntil) continue;
    items.push({kind: row.kind, title: row.title, body: row.body});
  }
  return {label: reply.label, timeZone: reply.timeZone, date: reply.date, ttlMs,
    scheduleState: reply.scheduleState, itemState: reply.itemState,
    schedule: reply.scheduleState === "ready" ? schedule : [],
    items: reply.itemState === "ready" ? items : []};
}
