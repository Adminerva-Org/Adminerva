"use strict";

const {activeRoles} = require("./tenant-access.js");
const {canonicalKey, loadActiveClassTvScope, isCurrentClassTvAdviser} = require("./school-class-tv.js");
const {displayConfigRef} = require("./school-class-tv-display-admin.js");
const {consumePairAttempt, pinAccepted, issueDevice, deviceAccepted} = require("./school-class-tv-pairing.js");
const {pilotScopes, sameScope} = require("./school-class-tv-policy.js");

const {MAX_ACTIVE_DEVICES, activeLeases, devicePoolRef, deviceRef, validDeviceId} = require("./school-class-tv-device-store.js");
const ADVISER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const ATTEMPTS_PER_SECTION = 24;
const unavailable = () => ({paired: false});

async function currentDisplayConfig({db, tx, scope, scopeId, now}) {
  const read = async ref => (await tx.get(ref)).data();
  const config = await read(displayConfigRef(db, scope, scopeId));
  if (!sameScope(config, scope) || config.scopeId !== scopeId || config.enabled !== true ||
      typeof config.adviserUid !== "string" || !ADVISER_ID.test(config.adviserUid) ||
      !Number.isSafeInteger(config.adviserRevision) || config.adviserRevision < 1 ||
      !Number.isSafeInteger(config.pinEpoch) || config.pinEpoch < 1) return null;
  const prefix = "schools/" + scope.schoolId + "/";
  const uid = config.adviserUid;
  try {
    await loadActiveClassTvScope({db, tx, scope, now});
  } catch (error) {
    if (error.code === "permission-denied") return null;
    throw error;
  }
  const [appointment, member] = await Promise.all([
    read(db.doc(prefix + "section_advisers/" + canonicalKey(scope.yearId, scope.sectionId, uid))),
    read(db.doc(prefix + "memberships/" + uid))
  ]);
  return isCurrentClassTvAdviser(appointment, scope, uid) && appointment.revision === config.adviserRevision &&
    member?.schoolId === scope.schoolId && activeRoles(member).includes("teacher") ? config : null;
}

// Internal service. The display transport must enforce its own origin and
// trusted source throttling before wiring this separately from the personal app.
function createClassTvPairingService({
  db, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER, now = Date.now
}) {
  return async input => {
    const scope = pilotScopes(configuredPilot()).find(entry => sameScope(input, entry));
    if (!scope || typeof input.pin !== "string" || !/^[0-9]{10}$/.test(input.pin)) return unavailable();
    const secret = pairingSecret();
    if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
        Buffer.from(secret, "base64url").toString("base64url") !== secret) return unavailable();
    const prefix = "schools/" + scope.schoolId + "/";
    const scopeId = canonicalKey(scope.yearId, scope.sectionId);
    const quotaRef = db.doc(prefix + "class_tv_pair_attempts/" + scopeId);
    const poolRef = devicePoolRef(db, scope, scopeId);
    return db.runTransaction(async tx => {
      const time = now();
      const previous = (await tx.get(quotaRef)).data();
      if (previous && (!sameScope(previous, scope) || previous.scopeId !== scopeId)) return unavailable();
      const budget = consumePairAttempt(previous, time, ATTEMPTS_PER_SECTION);
      if (!budget) return unavailable();
      const config = await currentDisplayConfig({db, tx, scope, scopeId, now: time});
      let device, leases;
      if (pinAccepted({scope, config, secret, pin: input.pin})) {
        const pool = (await tx.get(poolRef)).data();
        leases = activeLeases(pool, scope, scopeId, config.pinEpoch, time);
        if (leases && leases.length < MAX_ACTIVE_DEVICES) device = issueDevice({scope, config, secret, now: time});
      }

      // Unsuccessful attempts must commit the quota instead of throwing in the transaction.
      tx.set(quotaRef, {...scope, scopeId, ...budget});
      if (!device) return unavailable();
      const {deviceId, expiresAtMs} = device.credential;
      tx.set(poolRef, {...scope, scopeId, pinEpoch: config.pinEpoch, leases: [...leases, {deviceId, expiresAtMs}]});
      tx.create(deviceRef(db, scope, deviceId), {...device.record, scopeId});
      tx.create(db.collection(prefix + "class_tv_audit").doc(), {
        ...scope, action: "display_device_paired", deviceId, pinEpoch: config.pinEpoch, createdAtMs: time
      });
      return {paired: true, ...device.credential};
    });
  };
}

// Display feed and renewal must reauthorize once per operation, in the same
// transaction as the data reads. Return only the lease expiry, not stored secrets.
async function authorizeClassTvDevice({db, tx, scope, allowedPilot, input, secret, now}) {
  if (!Array.isArray(allowedPilot) || !allowedPilot.some(entry => sameScope(entry, scope)) ||
      !validDeviceId(input?.deviceId) || typeof input.token !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.token)) return null;
  const scopeId = canonicalKey(scope.yearId, scope.sectionId);
  const config = await currentDisplayConfig({db, tx, scope, scopeId, now});
  if (!config) return null;
  const {deviceId, token} = input;
  const record = (await tx.get(deviceRef(db, scope, deviceId))).data();
  if (record?.scopeId !== scopeId || !deviceAccepted({scope, config, record, secret, deviceId, token, now})) return null;
  return {expiresAtMs: record.expiresAtMs};
}

module.exports = {createClassTvPairingService, authorizeClassTvDevice};
