"use strict";

const {TenantAccessError} = require("./tenant-access.js");
const {sameScope} = require("./school-class-tv-policy.js");
const {preparePin} = require("./school-class-tv-pairing.js");

const deny = (code, message) => { throw new TenantAccessError(code, message); };

function displayConfigRef(db, scope, scopeId) {
  return db.doc("schools/" + scope.schoolId + "/class_tv_display_configs/" + scopeId);
}

function displayConfigSummary(config, context, uid) {
  return {
    enabled: config?.enabled === true,
    revision: config?.revision ?? 0,
    canRotate: context.permissions.adviser,
    canDisable: context.permissions.adviser || context.permissions.schoolAdmin,
    ...(context.permissions.adviser ? {
      configuredByCurrentAdviser: Boolean(config && config.adviserUid === uid &&
        config.adviserRevision === context.adviserRevision)
    } : {})
  };
}

async function manageDisplayConfig({db, tx, scope, scopeId, uid, input, now, context, secret}) {
  const {adviser, schoolAdmin} = context.permissions;
  const rotate = input.action === "display_rotate_pin";
  const disable = input.action === "display_disable";
  if (!(adviser || schoolAdmin) || (rotate && !adviser)) {
    deny("permission-denied", "This Class TV display action is not available to your role.");
  }
  const ref = displayConfigRef(db, scope, scopeId);
  const existing = (await tx.get(ref)).data();
  if (existing && (!sameScope(existing, scope) || existing.scopeId !== scopeId ||
      !Number.isSafeInteger(existing.revision) || existing.revision < 1 ||
      !Number.isSafeInteger(existing.pinEpoch) || existing.pinEpoch < 1 ||
      typeof existing.enabled !== "boolean" || typeof existing.adviserUid !== "string" ||
      !Number.isSafeInteger(existing.adviserRevision) || existing.adviserRevision < 1)) {
    deny("failed-precondition", "Class TV display settings require review.");
  }
  if (!rotate && !disable) return displayConfigSummary(existing, context, uid);
  const revision = existing?.revision ?? 0;
  if (input.expectedRevision !== revision || revision === Number.MAX_SAFE_INTEGER) {
    deny("failed-precondition", "Display settings changed. Reload and review before saving.");
  }
  if (disable && !existing?.enabled) return displayConfigSummary(existing, context, uid);

  let next, pin;
  if (rotate) {
    const prepared = preparePin({scope, secret, previousEpoch: existing?.pinEpoch ?? 0, now});
    if (!prepared) deny("failed-precondition", "Secure Class TV pairing is not configured.");
    pin = prepared.pin;
    next = {...prepared.record, scopeId, adviserUid: uid, adviserRevision: context.adviserRevision,
      revision: revision + 1};
  } else {
    // Enabling again requires a new rotation. Do not retain a disabled PIN verifier.
    next = {
      ...scope, scopeId, enabled: false, pinEpoch: existing.pinEpoch,
      adviserUid: existing.adviserUid, adviserRevision: existing.adviserRevision,
      revision: revision + 1, updatedAtMs: now
    };
  }
  tx.set(ref, next);
  tx.create(db.collection("schools/" + scope.schoolId + "/class_tv_audit").doc(), {
    ...scope, action: rotate ? "display_pin_rotated" : "display_disabled",
    actorUid: uid, previousRevision: revision, revision: next.revision, pinEpoch: next.pinEpoch, createdAtMs: now
  });
  // The active adviser sees the PIN once, on successful rotation only.
  return {...displayConfigSummary(next, context, uid), ...(rotate ? {pin} : {})};
}

module.exports = {displayConfigRef, manageDisplayConfig};
