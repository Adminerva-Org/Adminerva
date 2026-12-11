"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {preparePin, pinAccepted, issueDevice, deviceAccepted, consumePairAttempt, renewedDeviceExpiry, DEVICE_IDLE_MS, DEVICE_MAX_MS} =
  require("../school-class-tv-pairing.js");

const scope = {schoolId: "fixture", sectionId: "section-a", yearId: "year-a"};
const other = {...scope, sectionId: "section-b"};
const secret = Buffer.alloc(32, 41).toString("base64url"); // Non-production fixture.
const wrongSecret = Buffer.alloc(32, 42).toString("base64url");
const now = 1_000_000;
const pinInput = {scope, secret, now};

test("pairing requires a canonical scope, server secret and positive generation", () => {
  assert.equal(preparePin({...pinInput, secret: "weak"}), null);
  assert.equal(preparePin({...pinInput, scope: {...scope, sectionId: "../other"}}), null);
  assert.equal(preparePin({...pinInput, previousEpoch: -1}), null);
  const pin = preparePin(pinInput);
  assert.match(pin.pin, /^[0-9]{10}$/);
  assert.equal(pin.record.pinEpoch, 1);
  assert.equal("pin" in pin.record, false);
  assert.equal(Object.values(pin.record).includes(secret), false);
  assert.deepEqual(Object.keys(pin.record).sort(), [
    "enabled", "pinEpoch", "pinSalt", "pinVerifier", "schoolId", "sectionId", "updatedAtMs", "yearId"
  ]);
});

test("the same persistent PIN verifies across starts but not across sections, secrets or rotations", () => {
  const first = preparePin(pinInput);
  const request = {scope, secret, pin: first.pin, config: first.record};
  assert.equal(pinAccepted(request), true);
  assert.equal(pinAccepted(request), true);
  const alternate = (first.pin[0] === "0" ? "1" : "0") + first.pin.slice(1);
  assert.equal(pinAccepted({...request, pin: alternate}), false);
  assert.equal(pinAccepted({...request, scope: other, config: {...first.record, ...other}}), false);
  assert.equal(pinAccepted({...request, secret: wrongSecret}), false);
  assert.equal(pinAccepted({...request, config: {...first.record, enabled: false}}), false);
  assert.equal(pinAccepted({...request, config: {...first.record, pinEpoch: 2}}), false);
  const second = preparePin({...pinInput, previousEpoch: 1});
  assert.equal(second.record.pinEpoch, 2);
  assert.equal(pinAccepted({...request, config: second.record, pin: second.pin}), true);
});

test("issued device credentials are private, scoped, expiring and revocable", () => {
  const {record: config} = preparePin(pinInput);
  const issued = issueDevice({...pinInput, config});
  const request = {...pinInput, config, record: issued.record, ...issued.credential};
  assert.equal(deviceAccepted(request), true);
  assert.equal(issued.record.token, undefined);
  assert.notEqual(issued.record.verifier, issued.credential.token);
  assert.equal(deviceAccepted({...request, now: issued.credential.expiresAtMs}), false);
  assert.equal(deviceAccepted({...request, record: {...issued.record, state: "revoked"}}), false);
  assert.equal(deviceAccepted({...request, config: {...config, enabled: false}}), false);
  assert.equal(deviceAccepted({...request, config: {...config, pinEpoch: 2}}), false);
  assert.equal(deviceAccepted({...request, scope: other, config: {...config, ...other},
    record: {...issued.record, ...other}}), false);
  assert.equal(deviceAccepted({...request, token: preparePin(pinInput).pin}), false);
  assert.equal(issueDevice({...pinInput, config: {...config, enabled: false}}), null);
});

test("attempt counters reject exhausted or corrupt buckets and restart at the window boundary", () => {
  const period = 15 * 60 * 1000;
  const first = consumePairAttempt(null, period + 5, 2);
  assert.deepEqual(first, {windowStartMs: period, count: 1});
  const second = consumePairAttempt(first, period + 6, 2);
  assert.deepEqual(second, {windowStartMs: period, count: 2});
  assert.equal(consumePairAttempt(second, period + 7, 2), null);
  assert.deepEqual(consumePairAttempt(second, 2 * period, 2), {windowStartMs: 2 * period, count: 1});
  assert.equal(consumePairAttempt({windowStartMs: 3 * period, count: 0}, 2 * period, 2), null);
  assert.equal(consumePairAttempt({windowStartMs: period, count: -1}, period + 7, 2), null);
});


test("renewal remains bounded by absolute age and cannot extend expired or legacy credentials",()=>{
 const {record:config}=preparePin(pinInput);
 const {record,credential}=issueDevice({...pinInput,config});
 const day=86400000;
 assert.equal(credential.expiresAtMs,now+DEVICE_IDLE_MS);
 assert.equal(renewedDeviceExpiry(record,now+22*day),null);
 assert.equal(renewedDeviceExpiry(record,now+23*day),now+53*day);
 assert.equal(renewedDeviceExpiry(record,credential.expiresAtMs),null);
 const late={...record,renewedAtMs:now+145*day,expiresAtMs:now+175*day};
 assert.equal(renewedDeviceExpiry(late,now+170*day),now+DEVICE_MAX_MS);
 const capped={...late,renewedAtMs:now+170*day,expiresAtMs:now+DEVICE_MAX_MS};
 assert.equal(renewedDeviceExpiry(capped,now+179*day),null);
 assert.equal(deviceAccepted({...pinInput,config,record:capped,...credential,now:now+DEVICE_MAX_MS}),false);
 assert.equal(renewedDeviceExpiry({...record,leaseVersion:undefined},now+23*day),null);
});
