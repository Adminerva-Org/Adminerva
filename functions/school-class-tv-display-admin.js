"use strict";

const {TenantAccessError} = require("./tenant-access.js");
const {sameScope, CLASSROOM_CHANNEL, isClassroomChannel,POSTER_ROTATION_SECONDS,posterRotationSeconds} = require("./school-class-tv-policy.js");
const {activeLeases, devicePoolRef, deviceRef, validDeviceId} = require("./school-class-tv-device-store.js");
const {preparePin} = require("./school-class-tv-pairing.js");
const {allocateCode,recoverCode,codeRef,codeIndexRecord,retiredCodeIndexRecord,FORMATS}=require("./school-class-tv-access-code.js");

const deny = (code, message) => { throw new TenantAccessError(code, message); };
const CLASSROOM_THEMES = new Set(["midnight","ocean","forest","burgundy"]);
const classroomTheme = value => CLASSROOM_THEMES.has(value) ? value : "midnight";
const CLASSROOM_LAYOUTS=new Set(["standard","timetable","bulletin"]);
const CLASSROOM_READING_SIZES=new Set(["standard","large"]);
function classroomAppearance(config) {
  return {
    ...(config?.classroomTheme!==undefined?{classroomTheme:classroomTheme(config.classroomTheme)}:{}),
    ...(config?.classroomLayout!==undefined?{classroomLayout:CLASSROOM_LAYOUTS.has(config.classroomLayout)?config.classroomLayout:"standard"}:{}),
    ...(config?.classroomEffects!==undefined?{classroomEffects:config.classroomEffects===true}:{}),
    ...(config?.classroomReadingSize!==undefined?{classroomReadingSize:CLASSROOM_READING_SIZES.has(config.classroomReadingSize)?config.classroomReadingSize:"standard"}:{}),
    ...(config?.classroomShowAttendance!==undefined?{classroomShowAttendance:config.classroomShowAttendance===true}:{}),
    ...(config?.classroomPosterSeconds!==undefined?{classroomPosterSeconds:posterRotationSeconds(config.classroomPosterSeconds)}:{})
  };
}

function displayConfigRef(db, scope, scopeId) {
  return db.doc("schools/" + scope.schoolId + "/class_tv_display_configs/" + scopeId);
}

function displayConfigSummary(config, context, uid) {
  return {
    enabled: config?.enabled === true,
    ...classroomAppearance(config),
    revision: config?.revision ?? 0,
    canRotate: context.permissions.adviser,
    ...(config?.accessCodeKey ? {hasAccessCode:true} : {}),
    canDisable: context.permissions.adviser || context.permissions.schoolAdmin,
    ...(context.permissions.adviser ? {
      configuredByCurrentAdviser: Boolean(config && config.adviserUid === uid &&
        config.adviserRevision === context.adviserRevision)
    } : {})
  };
}

async function manageDisplayDevices({db, tx, scope, scopeId, uid, input, now, context, config}) {
  const revoke = input.action === "display_device_revoke";
  const currentAdviser = context.permissions.adviser && config?.adviserUid === uid &&
    config.adviserRevision === context.adviserRevision;
  if (revoke && !currentAdviser) deny("permission-denied", "Only the configuring adviser can revoke a TV device.");
  if (!config?.enabled || !(currentAdviser || context.permissions.schoolAdmin)) {
    if (revoke) deny("failed-precondition", "Display settings changed. Reload before revoking a device.");
    return {revision: config?.revision ?? 0, canRevoke: false, devices: []};
  }
  const poolRef = devicePoolRef(db, scope, scopeId);
  const pool = (await tx.get(poolRef)).data();
  const leases = activeLeases(pool, scope, scopeId, config.pinEpoch, now);
  if (!leases) deny("failed-precondition", "The TV device list requires review.");
  if (!revoke) {
    const refs=leases.map(({deviceId})=>deviceRef(db,scope,deviceId));
    const snapshots=[];
    if(refs.length&&typeof tx.getAll==="function")snapshots.push(...await tx.getAll(...refs));
    else for(const ref of refs)snapshots.push(await tx.get(ref));
    const devices = leases.map(({deviceId,expiresAtMs},i) => {
      const row = snapshots[i].data();
      if (!isClassroomChannel(row) || !sameScope(row,scope) || row.scopeId!==scopeId ||
          row.deviceId!==deviceId || row.pinEpoch!==config.pinEpoch || row.state!=="active" ||
          row.expiresAtMs!==expiresAtMs || !Number.isSafeInteger(row.createdAtMs) ||
          row.createdAtMs<0 || row.createdAtMs>now) deny("failed-precondition","The TV device list requires review.");
      const seen=row.lastVerifiedFeedAtMs;
      const lastVerifiedFeedAtMs=Number.isSafeInteger(seen)&&seen>=row.createdAtMs&&seen<=now?seen:null;
      const digest=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)?value:null;
      const gatewayRelease=lastVerifiedFeedAtMs!==null?digest(row.lastGatewayRelease):null;
      return {deviceId,expiresAtMs,pairedAtMs:row.createdAtMs,lastVerifiedFeedAtMs,
        ...(gatewayRelease?{lastGatewayRelease:gatewayRelease,lastReportedShellRelease:digest(row.lastReportedShellRelease)}:{})};
    });
    return {revision:config.revision,canRevoke:currentAdviser,devices};
  }

  if (!validDeviceId(input.deviceId) || input.expectedRevision !== config.revision ||
      !leases.some(row => row.deviceId === input.deviceId)) {
    deny("failed-precondition", "TV devices changed. Reload before revoking a device.");
  }
  const ref = deviceRef(db, scope, input.deviceId);
  const row = (await tx.get(ref)).data();
  const lease = leases.find(item => item.deviceId === input.deviceId);
  if (!sameScope(row, scope) || row.scopeId !== scopeId || row.deviceId !== input.deviceId ||
      row.state !== "active" || row.pinEpoch !== config.pinEpoch || row.expiresAtMs !== lease.expiresAtMs) {
    deny("failed-precondition", "The selected TV device requires review.");
  }
  tx.set(ref, {...scope, scopeId, deviceId: row.deviceId, pinEpoch: row.pinEpoch,
    state: "revoked", expiresAtMs: row.expiresAtMs, revokedAtMs: now});
  tx.set(poolRef, {...scope, scopeId, pinEpoch: config.pinEpoch,
    leases: leases.filter(item => item.deviceId !== row.deviceId)});
  tx.create(db.collection("schools/" + scope.schoolId + "/class_tv_audit").doc(), {
    ...scope, action: "display_device_revoked", actorUid: uid, deviceId: row.deviceId,
    pinEpoch: row.pinEpoch, createdAtMs: now
  });
  return {revoked: true};
}

async function manageDisplayConfig({db, tx, scope, scopeId, uid, input, now, context, secret, codeFormat}) {
  const {adviser, schoolAdmin} = context.permissions;
  const codeAction = input.action === "display_access_code" || input.action === "display_rotate_code";
  const rotate = input.action === "display_rotate_pin" || input.action === "display_rotate_code";
  const disable = input.action === "display_disable";
  const themeAction = input.action === "display_classroom_theme";
  if (!(adviser || schoolAdmin) || ((rotate || codeAction || themeAction) && !adviser)) {
    deny("permission-denied", "This Class TV display action is not available to your role.");
  }
  const ref = displayConfigRef(db, scope, scopeId);
  const existing = (await tx.get(ref)).data();
  if (existing && (!isClassroomChannel(existing) || !sameScope(existing, scope) || existing.scopeId !== scopeId ||
      !Number.isSafeInteger(existing.revision) || existing.revision < 1 ||
      !Number.isSafeInteger(existing.pinEpoch) || existing.pinEpoch < 1 ||
      typeof existing.enabled !== "boolean" || typeof existing.adviserUid !== "string" ||
      !Number.isSafeInteger(existing.adviserRevision) || existing.adviserRevision < 1)) {
    deny("failed-precondition", "Class TV display settings require review.");
  }
  if (input.action === "display_device_list" || input.action === "display_device_revoke") {
    return manageDisplayDevices({db, tx, scope, scopeId, uid, input, now, context, config: existing});
  }
  if (themeAction) {
    if (!CLASSROOM_THEMES.has(input.theme) ||
        (input.layout!==undefined&&!CLASSROOM_LAYOUTS.has(input.layout)) ||
        (input.effects!==undefined&&typeof input.effects!=="boolean") ||
        (input.readingSize!==undefined&&!CLASSROOM_READING_SIZES.has(input.readingSize)) ||
        (input.showAttendance!==undefined&&typeof input.showAttendance!=="boolean") ||
        (input.posterSeconds!==undefined&&!POSTER_ROTATION_SECONDS.includes(input.posterSeconds)))
      deny("invalid-argument","Choose supported classroom appearance settings.");
    if (!existing?.enabled || existing.adviserUid!==uid || existing.adviserRevision!==context.adviserRevision)
      deny("permission-denied","Only the configuring adviser can change classroom appearance.");
    if(input.expectedRevision!==existing.revision||existing.revision===Number.MAX_SAFE_INTEGER)
      deny("failed-precondition","Display settings changed. Reload before saving.");
    const previous=classroomAppearance(existing);
    const appearance={...previous,classroomTheme:input.theme,
      ...(input.layout!==undefined?{classroomLayout:input.layout}:{}),
      ...(input.effects!==undefined?{classroomEffects:input.effects}:{}),
      ...(input.readingSize!==undefined?{classroomReadingSize:input.readingSize}:{}),
      ...(input.showAttendance!==undefined?{classroomShowAttendance:input.showAttendance}:{}),
      ...(input.posterSeconds!==undefined?{classroomPosterSeconds:input.posterSeconds}:{})};
    if((previous.classroomTheme??"midnight")===appearance.classroomTheme &&
        (previous.classroomLayout??"standard")===(appearance.classroomLayout??"standard") &&
        (previous.classroomEffects??false)===(appearance.classroomEffects??false) &&
        (previous.classroomReadingSize??"standard")===(appearance.classroomReadingSize??"standard") &&
        (previous.classroomShowAttendance??true)===(appearance.classroomShowAttendance??true) &&
        (previous.classroomPosterSeconds??15)===(appearance.classroomPosterSeconds??15))
      return displayConfigSummary(existing,context,uid);
    const next={...existing,...appearance,revision:existing.revision+1,updatedAtMs:now};
    tx.set(ref,next);
    tx.create(db.collection("schools/"+scope.schoolId+"/class_tv_audit").doc(),{
      ...scope,action:"display_classroom_theme_changed",actorUid:uid,previousRevision:existing.revision,
      revision:next.revision,theme:next.classroomTheme,layout:next.classroomLayout??"standard",effects:next.classroomEffects===true,readingSize:next.classroomReadingSize??"standard",showAttendance:next.classroomShowAttendance??true,posterSeconds:next.classroomPosterSeconds??15,createdAtMs:now
    });
    return displayConfigSummary(next,context,uid);
  }
  if (input.action === "display_access_code") {
    if (!existing?.enabled || existing.adviserUid !== uid || existing.adviserRevision !== context.adviserRevision)
      deny("failed-precondition","Enable your classroom display first.");
    if(existing.accessCodeKey){
      const code=recoverCode({scope,config:existing,secret});
      if(!code)deny("failed-precondition","The existing access code cannot be recovered. Rotate it explicitly.");
      return {code};
    }
    // Migrate in place: retain the legacy verifier, epoch, devices and revision history.
    if(existing.revision===Number.MAX_SAFE_INTEGER)deny("failed-precondition","Display settings require review.");
    const allocated=await allocateCode({db,tx,scope,epoch:existing.pinEpoch,secret,format:codeFormat});
    if(!allocated)deny("unavailable","Could not allocate classroom access code.");
    const index=codeIndexRecord({scope,epoch:existing.pinEpoch,format:allocated.fields.accessCodeFormat,now});
    if(!index||index.channelId!==scopeId)deny("failed-precondition","Display scope requires review.");
    tx.create(allocated.ref,index);
    tx.set(ref,{...existing,...CLASSROOM_CHANNEL,channelId:scopeId,...allocated.fields,revision:existing.revision+1,updatedAtMs:now});
    tx.create(db.collection("schools/"+scope.schoolId+"/class_tv_audit").doc(),{
      ...scope,action:"display_code_migrated",actorUid:uid,pinEpoch:existing.pinEpoch,createdAtMs:now
    });
    return {code:allocated.code};
  }
  if (!rotate && !disable) return displayConfigSummary(existing, context, uid);
  const revision = existing?.revision ?? 0;
  if (input.expectedRevision !== revision || revision === Number.MAX_SAFE_INTEGER) {
    deny("failed-precondition", "Display settings changed. Reload and review before saving.");
  }
  if (disable && !existing?.enabled) return displayConfigSummary(existing, context, uid);

  let next, pin, allocated;
  if (rotate) {
    const prepared = preparePin({scope, secret, previousEpoch: existing?.pinEpoch ?? 0, now});
    if (!prepared) deny("failed-precondition", "Secure Class TV pairing is not configured.");
    pin = prepared.pin;
    next = {...prepared.record, ...CLASSROOM_CHANNEL, channelId:scopeId, scopeId, adviserUid: uid, adviserRevision: context.adviserRevision,
      revision: revision + 1};
    if(codeAction){
      allocated=await allocateCode({db,tx,scope,epoch:next.pinEpoch,secret,format:codeFormat});
      if(!allocated)deny("unavailable","Could not allocate classroom access code.");
      Object.assign(next,allocated.fields);
    }
  } else {
    // Enabling again requires a new rotation. Do not retain a disabled PIN verifier.
    next = {
      ...scope, ...CLASSROOM_CHANNEL, channelId:scopeId, scopeId, enabled: false, pinEpoch: existing.pinEpoch,
      adviserUid: existing.adviserUid, adviserRevision: existing.adviserRevision,
      revision: revision + 1, updatedAtMs: now
    };
  }
  Object.assign(next,classroomAppearance(existing));
  // A stale or corrupted pointer must never retire another channel's code.
  let oldRef,retired;
  if(existing?.accessCodeKey){
    if(!/^[A-Za-z0-9_-]{43}$/.test(existing.accessCodeKey))deny("failed-precondition","Display code requires review.");
    oldRef=codeRef(db,existing.accessCodeKey);
    const oldIndex=(await tx.get(oldRef)).data();
    const format=existing.accessCodeFormat??FORMATS.numeric;
    if(oldIndex&&((oldIndex.state!==undefined&&oldIndex.state!=="active")||!isClassroomChannel(oldIndex)||!sameScope(oldIndex,scope)||oldIndex.pinEpoch!==existing.pinEpoch||
      (oldIndex.channelId!==undefined&&oldIndex.channelId!==scopeId)||(oldIndex.codeFormat??FORMATS.numeric)!==format))
      deny("failed-precondition","Display code belongs to a different target.");
    retired=retiredCodeIndexRecord({scope,epoch:existing.pinEpoch,format,now});
    if(!retired||retired.channelId!==scopeId)deny("failed-precondition","Display code requires review.");
  }
  const index=allocated?codeIndexRecord({scope,epoch:next.pinEpoch,format:allocated.fields.accessCodeFormat,now}):null;
  if(allocated&&(!index||index.channelId!==scopeId))deny("failed-precondition","Display scope requires review.");
  if(oldRef)tx.set(oldRef,retired);
  if(allocated)tx.create(allocated.ref,index);
  tx.set(ref, next);
  tx.create(db.collection("schools/" + scope.schoolId + "/class_tv_audit").doc(), {
    ...scope, action: rotate ? "display_pin_rotated" : "display_disabled",
    actorUid: uid, previousRevision: revision, revision: next.revision, pinEpoch: next.pinEpoch, createdAtMs: now
  });
  // New access codes remain encrypted and retrievable by the current adviser.
  return {...displayConfigSummary(next, context, uid), ...(allocated ? {code:allocated.code} : rotate ? {pin} : {})};
}

module.exports = {displayConfigRef, manageDisplayConfig, classroomAppearance};
