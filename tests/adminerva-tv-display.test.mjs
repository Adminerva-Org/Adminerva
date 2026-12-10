import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pairingInput, deviceCredential, receivedFeed} from "../apps/adminerva-tv/protocol.mjs";

const start = Date.UTC(2026, 11, 10, 1);
const feed = {label: "Anselm", date: "2026-12-10", timeZone: "Asia/Manila",
  serverNow: start, validUntil: start + 20_000, scheduleState: "ready", itemState: "ready",
  schedule: [{startTime: "09:00", endTime: "10:00", subject: "Programming", privateName: "not shown"}],
  items: [{kind: "event", title: "Supplies", body: "Bring paper", visibleUntil: start + 20_000, authorUid: "not shown"}]};

test("pairing takes an exact locator and preserves leading PIN zeroes", () => {
  assert.deepEqual(pairingInput("mcs/anselm/year-a", "0012345678"),
    {schoolId: "mcs", sectionId: "anselm", yearId: "year-a", pin: "0012345678"});
  for (const locator of ["anselm", "mcs/anselm/year-a/extra", "mcs/../year-a", "mcs/a?b/year-a"]) {
    assert.equal(pairingInput(locator, "0012345678"), null);
  }
  assert.equal(pairingInput("mcs/anselm/year-a", 12345678), null);
});

test("the device credential excludes PIN and personal properties", () => {
  const scope = pairingInput("mcs/anselm/year-a", "0012345678");
  const deviceId = "a".repeat(22), token = "b".repeat(43);
  assert.deepEqual(deviceCredential(scope, {deviceId, token, expiresAtMs: start, uid: "not-metadata"}),
    {schoolId: "mcs", sectionId: "anselm", yearId: "year-a", deviceId, token, expiresAtMs: start});
  assert.equal(deviceCredential(scope, {deviceId: "../device-name", token, expiresAtMs: start}), null);
});

test("display payload is allowlisted and its freshness includes network time", () => {
  const mapped = receivedFeed(feed, 500);
  assert.equal(mapped.ttlMs, 19500);
  assert.deepEqual(mapped.schedule, [{startTime: "09:00", endTime: "10:00", subject: "Programming"}]);
  assert.deepEqual(mapped.items, [{kind: "event", title: "Supplies", body: "Bring paper"}]);
  assert.equal(receivedFeed(feed, 20000), null);
  assert.equal(receivedFeed({...feed, timeZone: "fake/timezone"}, 0), null);
  assert.equal(receivedFeed({...feed, validUntil: start + 100_000}, 0).ttlMs, 30000);
  assert.deepEqual(receivedFeed({...feed, itemState: "unavailable"}, 0).items, []);
});

test("dedicated app shell is independent of personal auth and does not store classroom data", async () => {
  const html = await readFile(new URL("../apps/adminerva-tv/index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../apps/adminerva-tv/display.mjs", import.meta.url), "utf8");
  assert.match(html, /id="pin" type="password" inputmode="numeric"/);
  assert.doesNotMatch(html, /firebase|service-worker|adminerva-nav/i);
  assert.match(script, /credentials: "omit", redirect: "error", cache: "no-store"/);
  assert.doesNotMatch(script, /innerHTML|sessionStorage|localStorage/);
});

test("disconnect clears the local screen before the network release and does not retain the token", async () => {
  const script = await readFile(new URL("../apps/adminerva-tv/display.mjs", import.meta.url), "utf8");
  assert.match(script, /reset\("Disconnecting this classroom display…"[\s\S]*?await api\("release", request, controller\)/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|sendBeacon/);
});
