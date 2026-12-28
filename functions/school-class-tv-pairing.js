"use strict";

const {createHmac, randomBytes, randomInt, timingSafeEqual} = require("node:crypto");
const {pilotScope, sameScope, sameDisplayScope, isClassroomChannel} = require("./school-class-tv-policy.js");

const {informationTarget}=require("./school-display-channel-types.js");

const PIN = /^[0-9]{10}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;
const SALT = /^[A-Za-z0-9_-]{22}$/;
const MS_8_HOURS = 8 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const DEVICE_IDLE_MS = 30 * DAY;
const DEVICE_MAX_MS = 180 * DAY;
const RENEW_WITHIN_MS = 7 * DAY;
const WINDOW_MS = 15 * 60 * 1000;

function validScope(scope) {
  return scope && [scope.schoolId, scope.sectionId, scope.yearId].every(id => typeof id === "string") &&
    Boolean(pilotScope([scope.schoolId, scope.sectionId, scope.yearId].join("/")));
}

function pepper(value) {
  if (typeof value !== "string" || !TOKEN.test(value)) return null;
  const key = Buffer.from(value, "base64url");
  return key.length === 32 && key.toString("base64url") === value ? key : null;
}

function validTime(now) {
  return Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(now + DEVICE_MAX_MS);
}

function validEpoch(epoch) {
  return Number.isSafeInteger(epoch) && epoch > 0;
}

function signature(key, kind, scope, ...fields) {
  const lobby=informationTarget(scope);
  const binding=lobby?["adminerva-display-device-v1",kind,lobby.schoolId,lobby.channelId,lobby.channelType,lobby.displayMode,...fields]:
    ["adminerva-class-tv-v1",kind,scope.schoolId,scope.sectionId,scope.yearId,...fields];
  return createHmac("sha256", key).update(JSON.stringify(binding)).digest("base64url");
}

function matches(expected, stored) {
  if (typeof stored !== "string" || !TOKEN.test(stored)) return false;
  return timingSafeEqual(Buffer.from(expected, "ascii"), Buffer.from(stored, "ascii"));
}

function validConfiguration(config, scope) {
  if(informationTarget(scope))return sameDisplayScope(config,scope)&&config.enabled===true&&config.status==="active"&&validEpoch(config.pinEpoch);
  return isClassroomChannel(scope)&&isClassroomChannel(config)&&validScope(scope) && sameScope(config, scope) &&
    config.enabled === true && validEpoch(config.pinEpoch) &&
    typeof config.pinSalt === "string" && SALT.test(config.pinSalt) &&
    typeof config.pinVerifier === "string" && TOKEN.test(config.pinVerifier);
}

function preparePin({scope, secret, previousEpoch = 0, now}) {
  const key = pepper(secret);
  if (!key || !isClassroomChannel(scope) || !validScope(scope) || !validTime(now) ||
      !Number.isSafeInteger(previousEpoch) || previousEpoch < 0 || previousEpoch >= Number.MAX_SAFE_INTEGER) {
    return null;
  }
  const pin = String(randomInt(10_000_000_000)).padStart(10, "0");
  const pinSalt = randomBytes(16).toString("base64url");
  const pinEpoch = previousEpoch + 1;
  return {
    pin,
    record: {
      schoolId: scope.schoolId, sectionId: scope.sectionId, yearId: scope.yearId,
      enabled: true, pinEpoch, pinSalt,
      pinVerifier: signature(key, "pin", scope, pinEpoch, pinSalt, pin),
      updatedAtMs: now
    }
  };
}

function pinAccepted({scope, config, secret, pin}) {
  const key = pepper(secret);
  return Boolean(key && isClassroomChannel(scope) && validConfiguration(config, scope) && typeof pin === "string" && PIN.test(pin) &&
    matches(signature(key, "pin", scope, config.pinEpoch, config.pinSalt, pin), config.pinVerifier));
}

// Call only after transactional pairing has checked the exact scope, eligible
// school year, active adviser and a successful rate-limited PIN verification.
function issueDevice({scope, config, secret, now}) {
  const key = pepper(secret);
  if (!key || !validConfiguration(config, scope) || !validTime(now)) return null;
  const deviceId = randomBytes(16).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  const expiresAtMs = now + DEVICE_IDLE_MS;
  return {
    credential: {deviceId, token, expiresAtMs},
    record: {
      ...(informationTarget(scope)||{schoolId:scope.schoolId,sectionId:scope.sectionId,yearId:scope.yearId}),
      deviceId, pinEpoch: config.pinEpoch, state: "active", createdAtMs: now, expiresAtMs, leaseVersion: 2, renewedAtMs: now,
      verifier: signature(key, "device", scope, config.pinEpoch, deviceId, token)
    }
  };
}

function deviceAccepted({scope, config, record, secret, deviceId, token, now}) {
  const key = pepper(secret);
  return Boolean(key && validTime(now) && validConfiguration(config, scope) &&
    typeof deviceId === "string" && DEVICE_ID.test(deviceId) &&
    typeof token === "string" && TOKEN.test(token) &&
    sameDisplayScope(record, scope) && record.state === "active" && record.deviceId === deviceId &&
    record.pinEpoch === config.pinEpoch && Number.isSafeInteger(record.createdAtMs) &&
    Number.isSafeInteger(record.expiresAtMs) && record.createdAtMs <= now &&
    record.expiresAtMs > now && validLeaseWindow(record, now) &&
    matches(signature(key, "device", scope, record.pinEpoch, deviceId, token), record.verifier));
}

// Existing eight-hour records remain bounded by their original expiry. New
// leases are renewable but cannot outlive the absolute age of the pairing.
function validLeaseWindow(record, now) {
  if (record.leaseVersion === undefined) return record.expiresAtMs <= record.createdAtMs + MS_8_HOURS;
  return record.leaseVersion === 2 && Number.isSafeInteger(record.renewedAtMs) &&
    record.renewedAtMs >= record.createdAtMs && record.renewedAtMs <= now &&
    record.expiresAtMs <= record.renewedAtMs + DEVICE_IDLE_MS &&
    record.expiresAtMs <= record.createdAtMs + DEVICE_MAX_MS;
}

function renewedDeviceExpiry(record, now) {
  if (!record || record.leaseVersion !== 2 || !validTime(now) ||
      !validLeaseWindow(record, now) || record.expiresAtMs <= now ||
      record.expiresAtMs - now > RENEW_WITHIN_MS) return null;
  const next = Math.min(now + DEVICE_IDLE_MS, record.createdAtMs + DEVICE_MAX_MS);
  return next > record.expiresAtMs ? next : null;
}

// Apply to both a section-wide and a server-derived source bucket in the same
// transaction that issues a device; clients must never set the bucket identity.
function consumePairAttempt(previous, now, maxAttempts) {
  if (!validTime(now) || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) return null;
  const windowStartMs = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  if (previous && (!Number.isSafeInteger(previous.windowStartMs) || previous.windowStartMs > windowStartMs ||
      !Number.isSafeInteger(previous.count) || previous.count < 0 || previous.count > 100)) return null;
  const count = previous?.windowStartMs === windowStartMs ? previous.count : 0;
  if (count >= maxAttempts) return null;
  return {windowStartMs, count: count + 1};
}

module.exports = {preparePin, pinAccepted, issueDevice, deviceAccepted, consumePairAttempt, renewedDeviceExpiry, DEVICE_IDLE_MS, DEVICE_MAX_MS};
