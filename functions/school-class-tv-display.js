"use strict";

const {activeRoles} = require("./tenant-access.js");
const {mediaPublicationEnabled,reviewedMediaAsset,MAX_BYTES}=require("./school-display-media.js");
const {canonicalKey, loadActiveClassTvScope, isCurrentClassTvAdviser, readClassTvDocuments} = require("./school-class-tv.js");
const {displayConfigRef, classroomAppearance} = require("./school-class-tv-display-admin.js");
const {codeKey,codeRef,accessCodeFormat,FORMATS}=require("./school-class-tv-access-code.js");
const {resolveAccessCodeTarget}=require("./school-display-channels.js");
const {informationTarget,informationRuntimeAllowed}=require("./school-display-channel-types.js");
const {pairLobby,releaseLobby}=require("./school-class-tv-lobby.js");
const {consumePairAttempt, pinAccepted, issueDevice, deviceAccepted, renewedDeviceExpiry} = require("./school-class-tv-pairing.js");
const {sameScope, CANONICAL_SCOPE_MODE, requestedTvScope, CLASSROOM_CHANNEL, isClassroomChannel} = require("./school-class-tv-policy.js");

const {MAX_ACTIVE_DEVICES, activeLeases, devicePoolRef, deviceRef, validDeviceId} = require("./school-class-tv-device-store.js");
const ADVISER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const ATTEMPTS_PER_SECTION = 24;
const ATTEMPTS_PER_TRUSTED_SOURCE = 8;
const SOURCE_KEY = /^[A-Za-z0-9_-]{43}$/;
const unavailable = () => ({paired: false});

async function currentDisplayConfig({db, tx, scope, scopeId, now}) {
  const read = async ref => (await tx.get(ref)).data();
  const config = await read(displayConfigRef(db, scope, scopeId));
  if (!isClassroomChannel(config) || !sameScope(config, scope) || config.scopeId !== scopeId || config.enabled !== true ||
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
  const [appointment, member] = await readClassTvDocuments(tx, [
    db.doc(prefix + "section_advisers/" + canonicalKey(scope.yearId, scope.sectionId, uid)),
    db.doc(prefix + "memberships/" + uid)
  ]);
  return isCurrentClassTvAdviser(appointment, scope, uid) && appointment.revision === config.adviserRevision &&
    member?.schoolId === scope.schoolId && activeRoles(member).includes("teacher") ? config : null;
}

function pairingBudget(previous, time, trustedSource) {
  const section = consumePairAttempt(previous, time, ATTEMPTS_PER_SECTION);
  if (!section) return null;
  const sources = previous?.windowStartMs === section.windowStartMs ? previous.sources ?? [] : [];
  if (!Array.isArray(sources) || sources.length > ATTEMPTS_PER_SECTION ||
      sources.some(row => !row || typeof row.key !== "string" || !SOURCE_KEY.test(row.key) ||
        !Number.isSafeInteger(row.count) || row.count < 1 || row.count > ATTEMPTS_PER_TRUSTED_SOURCE) ||
      new Set(sources.map(row => row.key)).size !== sources.length) return null;
  const local = sources.find(row => row.key === trustedSource);
  const next = consumePairAttempt(local ? {windowStartMs: section.windowStartMs, count: local.count} : null,
    time, ATTEMPTS_PER_TRUSTED_SOURCE);
  if (!next) return null;
  return {...section, sources: [
    ...sources.filter(row => row.key !== trustedSource), {key: trustedSource, count: next.count}
  ]};
}

// The second argument is supplied exclusively by the authenticated display
// transport. Never pass a request body or browser-provided IP into that slot.
function createClassTvPairingService({
  db, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER, lobbyEnabled=()=>false, departmentEnabled=()=>false, now = Date.now
}) {
  return async (input, trustedSource) => {
    if (typeof trustedSource !== "string" || !SOURCE_KEY.test(trustedSource)) return unavailable();
    const mode = configuredPilot();
    const format=accessCodeFormat(input?.code);
    const codeOnly=Boolean(format && Object.keys(input).length===1);
    const legacyScope = requestedTvScope(input, mode);
    if (!codeOnly && (!legacyScope || typeof input.pin !== "string" || !/^[0-9]{10}$/.test(input.pin))) return unavailable();
    if(codeOnly && mode!==CANONICAL_SCOPE_MODE)return unavailable();
    const secret = pairingSecret();
    if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
        Buffer.from(secret, "base64url").toString("base64url") !== secret) return unavailable();
    return db.runTransaction(async tx => {
      const time = now();
      let scope=legacyScope, lookup=null, index=null, globalBudget=null, globalRef=null;
      if(codeOnly){
        lookup=codeKey(secret,input.code);
        if(!lookup)return unavailable();
        // Bound even misses; a fixed server-only counter cannot be bypassed by
        // random codes or spoofed network headers. No per-guess document creation.
        globalRef=db.doc("system_private/class_tv_code_budget");
        globalBudget=consumePairAttempt((await tx.get(globalRef)).data(),time,100);
        if(!globalBudget)return unavailable();
        index=(await tx.get(codeRef(db,lookup))).data();
        const target=resolveAccessCodeTarget(index,input.code);
        if(informationRuntimeAllowed(target,lobbyEnabled(),departmentEnabled())){
          const result=await pairLobby({db,tx,target,lookup,secret,time,trustedSource,pairingBudget});
          tx.set(globalRef,globalBudget);
          return result;
        }
        // Unimplemented types never reach classroom storage.
        scope=target?.channelType==="classroom"?requestedTvScope(target,mode):null;
      }
      function finish(result){
        if(globalBudget)tx.set(globalRef,globalBudget);
        return result;
      }
      if(!scope)return finish(unavailable());
      const prefix = "schools/" + scope.schoolId + "/";
      const scopeId = canonicalKey(scope.yearId, scope.sectionId);
      const quotaRef = db.doc(prefix + "class_tv_pair_attempts/" + scopeId);
      const poolRef = devicePoolRef(db, scope, scopeId);
      const previous = (await tx.get(quotaRef)).data();
      if (previous && (!sameScope(previous, scope) || previous.scopeId !== scopeId)) return finish(unavailable());
      const budget = pairingBudget(previous, time, trustedSource);
      if (!budget) return finish(unavailable());
      const config = await currentDisplayConfig({db, tx, scope, scopeId, now: time});
      // Public requests for arbitrary or disabled scopes must not create quota records.
      if (mode === CANONICAL_SCOPE_MODE && !config) return finish(unavailable());
      let device, leases;
      if (codeOnly ? config?.accessCodeKey===lookup && config.pinEpoch===index?.pinEpoch && (config.accessCodeFormat??FORMATS.numeric)===format && (config.channelId===undefined ? format===FORMATS.numeric : config.channelId===scopeId) : pinAccepted({scope, config, secret, pin: input.pin})) {
        const pool = (await tx.get(poolRef)).data();
        leases = activeLeases(pool, scope, scopeId, config.pinEpoch, time);
        if (leases && leases.length < MAX_ACTIVE_DEVICES) device = issueDevice({scope, config, secret, now: time});
      }

      // Unsuccessful attempts must commit the quota instead of throwing in the transaction.
      tx.set(quotaRef, {...scope, scopeId, ...budget});
      if (!device) return finish(unavailable());
      const {deviceId, expiresAtMs} = device.credential;
      tx.set(poolRef, {...scope, scopeId, pinEpoch: config.pinEpoch, leases: [...leases, {deviceId, expiresAtMs}]});
      tx.create(deviceRef(db, scope, deviceId), {...device.record, ...CLASSROOM_CHANNEL, scopeId});
      tx.create(db.collection(prefix + "class_tv_audit").doc(), {
        ...scope, action: "display_device_paired", deviceId, pinEpoch: config.pinEpoch, createdAtMs: time
      });
      return finish({paired: true, ...device.credential, ...(codeOnly?{...scope,...CLASSROOM_CHANNEL}:{})});
    });
  };
}

// Display feed and renewal must reauthorize once per operation, in the same
// transaction as the data reads. Return only the lease expiry, not stored secrets.
async function loadAuthorizedDevice({db, tx, scope, allowedPilot, input, secret, now}) {
  if (!isClassroomChannel(input) || !Array.isArray(allowedPilot) || !allowedPilot.some(entry => sameScope(entry, scope)) ||
      !validDeviceId(input?.deviceId) || typeof input.token !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.token)) return null;
  const scopeId = canonicalKey(scope.yearId, scope.sectionId);
  const config = await currentDisplayConfig({db, tx, scope, scopeId, now});
  if (!config) return null;
  const {deviceId, token} = input;
  const record = (await tx.get(deviceRef(db, scope, deviceId))).data();
  if (!isClassroomChannel(record) || record?.scopeId !== scopeId || !deviceAccepted({scope, config, record, secret, deviceId, token, now})) return null;
  return {expiresAtMs: record.expiresAtMs, pinEpoch: config.pinEpoch, record,
    ...classroomAppearance(config)};
}

async function authorizeClassTvDevice(context) {
  const lease = await loadAuthorizedDevice(context);
  return lease ? {expiresAtMs: lease.expiresAtMs} : null;
}

// Prepare renewal only after verifying the exact device and matching pool
// entry. The caller commits the plan after all feed reads have completed.
async function prepareClassTvRenewal(context) {
  const lease = await loadAuthorizedDevice(context);
  if (!lease) return null;
  const {db, tx, scope, input, now, releaseObservation} = context;
  const digest=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)?value:null;
  const serving=digest(releaseObservation?.gatewayRelease);
  // Refresh observation only with the existing bounded feed touch or renewal.
  // Clear missing claims rather than retaining an obsolete version as current.
  const health={lastVerifiedFeedAtMs:now,lastGatewayRelease:serving,lastReportedShellRelease:serving?digest(releaseObservation?.shellRelease):null};
  const appearance = classroomAppearance(lease);
  const next = renewedDeviceExpiry(lease.record, now);
  const lastSeen = lease.record.lastVerifiedFeedAtMs;
  const touch = !Number.isSafeInteger(lastSeen) || lastSeen < lease.record.createdAtMs || lastSeen > now || now-lastSeen >= 300000;
  if (!next && !touch) return {...appearance,expiresAtMs: lease.expiresAtMs, apply: () => {}};
  const scopeId = canonicalKey(scope.yearId, scope.sectionId);
  const poolRef = devicePoolRef(db, scope, scopeId);
  const pool = (await tx.get(poolRef)).data();
  const leases = activeLeases(pool, scope, scopeId, lease.pinEpoch, now);
  if (!leases?.some(row => row.deviceId === input.deviceId && row.expiresAtMs === lease.expiresAtMs)) return null;
  if (!next) return {...appearance,expiresAtMs: lease.expiresAtMs, apply: () => {
    tx.set(deviceRef(db, scope, input.deviceId), {...lease.record,...health});
  }};
  return {...appearance,expiresAtMs: next, apply: () => {
    tx.set(deviceRef(db, scope, input.deviceId), {...lease.record, expiresAtMs: next, renewedAtMs: now,...health});
    tx.set(poolRef, {...scope, scopeId, pinEpoch: lease.pinEpoch,
      leases: leases.map(row => row.deviceId === input.deviceId ? {...row, expiresAtMs: next} : row)});
    tx.create(db.collection("schools/" + scope.schoolId + "/class_tv_audit").doc(), {
      ...scope, action: "display_device_renewed", deviceId: input.deviceId,
      pinEpoch: lease.pinEpoch, createdAtMs: now, expiresAtMs: next
    });
  }};
}

function createClassTvReleaseService({
  db, configuredPilot = () => process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret = () => process.env.ADMINERVA_CLASS_TV_PIN_PEPPER, lobbyEnabled=()=>false, departmentEnabled=()=>false, now = Date.now
}) {
  return async input => {
    if(informationTarget(input))return informationRuntimeAllowed(input,lobbyEnabled(),departmentEnabled())&&configuredPilot()===CANONICAL_SCOPE_MODE?
      db.runTransaction(tx=>releaseLobby({db,tx,input,secret:pairingSecret(),now:now()})):null;
    const scope = requestedTvScope(input, configuredPilot());
    const allowedPilot = scope ? [scope] : [];
    if (!scope) return null;
    const scopeId = canonicalKey(scope.yearId, scope.sectionId);
    return db.runTransaction(async tx => {
      const time = now();
      const lease = await loadAuthorizedDevice({db, tx, scope, allowedPilot, input, secret: pairingSecret(), now: time});
      if (!lease) return null;
      const {deviceId} = input;
      const poolRef = devicePoolRef(db, scope, scopeId);
      const pool = (await tx.get(poolRef)).data();
      const leases = activeLeases(pool, scope, scopeId, lease.pinEpoch, time);
      if (!leases?.some(row => row.deviceId === deviceId && row.expiresAtMs === lease.expiresAtMs)) return null;
      tx.set(deviceRef(db, scope, deviceId), {
        ...scope, scopeId, deviceId, pinEpoch: lease.pinEpoch, state: "revoked", expiresAtMs: lease.expiresAtMs,
        revokedAtMs: time
      });
      tx.set(poolRef, {...scope, scopeId, pinEpoch: lease.pinEpoch, leases: leases.filter(row => row.deviceId !== deviceId)});
      tx.create(db.collection("schools/" + scope.schoolId + "/class_tv_audit").doc(), {
        ...scope, action: "display_device_released", deviceId, pinEpoch: lease.pinEpoch, createdAtMs: time
      });
      return {released: true};
    });
  };
}

// Independent default-off delivery gate. Neither authoring nor review enables it.
function mediaDeliveryEnabled(env=process.env){
  return mediaPublicationEnabled(env)&&env.ADMINERVA_TV_MEDIA_DELIVERY_ENABLED==="true";
}
const MEDIA_ITEM=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const MEDIA_DIGEST=/^[a-f0-9]{64}$/;

// Read-only, exact publication authorization; never renew a lease or look up
// a media blob merely because a caller knows its digest. Private transport only.
function createClassTvMediaService({
  db, configuredPilot=()=>process.env.ADMINERVA_CLASS_TV_PILOT_SCOPES,
  pairingSecret=()=>process.env.ADMINERVA_CLASS_TV_PIN_PEPPER,
  deliveryEnabled=()=>mediaDeliveryEnabled(),now=Date.now
}){
  return async input=>{
    if(deliveryEnabled()!==true||!input||!isClassroomChannel(input)||informationTarget(input)||
       typeof input.itemId!=="string"||!MEDIA_ITEM.test(input.itemId)||
       typeof input.assetId!=="string"||!MEDIA_DIGEST.test(input.assetId)||
       !Number.isSafeInteger(input.revision)||input.revision<1)return null;
    const scope=requestedTvScope(input,configuredPilot());
    if(!scope)return null;
    const scopeId=canonicalKey(scope.yearId,scope.sectionId);
    return db.runTransaction(async tx=>{
      const time=now();
      if(!Number.isSafeInteger(time)||time<0)return null;
      const lease=await loadAuthorizedDevice({db,tx,scope,allowedPilot:[scope],input,secret:pairingSecret(),now:time});
      if(!lease)return null;
      const pool=(await tx.get(devicePoolRef(db,scope,scopeId))).data();
      const leases=activeLeases(pool,scope,scopeId,lease.pinEpoch,time);
      if(!leases?.some(row=>row.deviceId===input.deviceId&&row.expiresAtMs===lease.expiresAtMs))return null;
      const row=(await tx.get(db.doc("schools/"+scope.schoolId+"/class_tv_publications/"+scopeId+"_"+input.itemId))).data();
      if(!sameScope(row,scope)||row.scopeId!==scopeId||row.itemId!==input.itemId||
         row.revision!==input.revision||row.mediaAssetId!==input.assetId||
         row.status!=="published"||row.audience!=="class-display"||
         !["announcement","event","reminder"].includes(row.kind)||
         typeof row.title!=="string"||!row.title.trim()||row.title.length>100||
         !Number.isSafeInteger(row.visibleFrom)||!Number.isSafeInteger(row.visibleUntil)||
         row.visibleFrom>time||row.visibleUntil<=time)return {available:false};
      let reviewed;
      try{reviewed=await reviewedMediaAsset({db,tx,schoolId:scope.schoolId,assetId:input.assetId});}
      catch(error){if(error?.code==="failed-precondition")return {available:false};throw error;}
      const bytes=Buffer.from(reviewed.image.base64,"base64");
      if(!bytes.length||bytes.length>MAX_BYTES||bytes.length!==reviewed.asset.byteLength)return {available:false};
      // Check again after async reads. Use a short authorization horizon even
      // for a long notice or device lease. The caller must not cache the bytes.
      const checkedAt=now();
      const validUntil=Math.min(time+30000,row.visibleUntil,lease.expiresAtMs);
      if(!Number.isSafeInteger(checkedAt)||checkedAt<time||checkedAt>=validUntil||deliveryEnabled()!==true)return {available:false};
      return {available:true,bytes,assetId:input.assetId,serverNow:checkedAt,validUntil};
    });
  };
}

module.exports = {createClassTvPairingService, authorizeClassTvDevice, prepareClassTvRenewal, createClassTvReleaseService, createClassTvMediaService, mediaDeliveryEnabled};
