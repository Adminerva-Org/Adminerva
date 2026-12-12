"use strict";

const {sameDisplayScope} = require("./school-class-tv-policy.js");

const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;
const MAX_ACTIVE_DEVICES = 3;
const prefix = scope => "schools/" + scope.schoolId + "/";

function validDeviceId(value) {
  return typeof value === "string" && DEVICE_ID.test(value);
}

function devicePoolRef(db, scope, scopeId) {
  return db.doc(prefix(scope) + "class_tv_device_pools/" + scopeId);
}

function deviceRef(db, scope, deviceId) {
  if (!validDeviceId(deviceId)) throw new TypeError("Invalid display device ID");
  return db.doc(prefix(scope) + "class_tv_devices/" + deviceId);
}

function activeLeases(pool, scope, scopeId, pinEpoch, now) {
  if (!pool) return [];
  if (!sameDisplayScope(pool, scope) || pool.scopeId !== scopeId || !Number.isSafeInteger(pool.pinEpoch) ||
      pool.pinEpoch < 1 || pool.pinEpoch > pinEpoch || !Array.isArray(pool.leases) ||
      pool.leases.length > MAX_ACTIVE_DEVICES || pool.leases.some(row =>
        !row || !validDeviceId(row.deviceId) || !Number.isSafeInteger(row.expiresAtMs) ||
        row.expiresAtMs < 0)) return null;
  if (new Set(pool.leases.map(row => row.deviceId)).size !== pool.leases.length) return null;
  return pool.pinEpoch === pinEpoch ? pool.leases.filter(row => row.expiresAtMs > now) : [];
}

module.exports = {MAX_ACTIVE_DEVICES, validDeviceId, devicePoolRef, deviceRef, activeLeases};
