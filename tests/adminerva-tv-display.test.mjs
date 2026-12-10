import vm from "node:vm";
import {verifyDisplayOrigin,configureDisplayPwa} from "../apps/adminerva-tv/pwa.mjs";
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

test("only the dedicated origin can start the display or claim a service worker", async () => {
  const location = new URL("https://display.example.invalid/");
  const response = origin => ({ok:true,headers:new Map([["X-Adminerva-TV-Origin",origin]])});
  const fetch = async (_path, opts) => {assert.equal(opts.method,"HEAD");return response(location.origin);};
  assert.equal(await verifyDisplayOrigin({location,fetch}),true);
  assert.equal(await verifyDisplayOrigin({location,fetch:async()=>response("https://personal.example.invalid")}),false);
  assert.equal(await verifyDisplayOrigin({location:new URL("https://display.example.invalid/path"),fetch}),false);
  let registered = false;
  const navigator={serviceWorker:{getRegistration:async()=>({active:{scriptURL:location.origin+"/app-sw.js"}}),
    register:async()=>{registered=true;}}};
  assert.equal(await configureDisplayPwa({location,fetch,navigator,document:{}}),false);
  assert.equal(registered,false);
  navigator.serviceWorker.getRegistration=async()=>undefined;
  const document={querySelector:()=>null,createElement:()=>({}),head:{append:link=>assert.equal(link.href,"/tv.webmanifest")}};
  assert.equal(await configureDisplayPwa({location,fetch,navigator,document}),true);
  assert.equal(registered,true);
});

test("the TV worker caches only the neutral shell and never intercepts the display API", async () => {
  const script=await readFile(new URL("../apps/adminerva-tv/tv-sw.js",import.meta.url),"utf8");
  const events={}, stored=[], removed=[];
  const origin="https://display.example.invalid";
  const offline=new Response("<h1>Offline</h1>",{headers:{"Content-Type":"text/html"}});
  const context={
    self:{addEventListener:(name,handler)=>{events[name]=handler;},location:{origin}},
    fetch:async (path,request)=>{
      if(path==="/"&&request.method==="HEAD")return new Response(null,{headers:{"X-Adminerva-TV-Origin":origin}});
      if(path==="/tv-offline.html")return offline;
      throw Error("Connection down");
    },
    caches:{open:async()=>({put:async(key)=>stored.push(key),match:async()=>offline}),
      keys:async()=>["adminerva-tv-offline-v0","adminerva-tv-offline-v1","personal-app"],delete:async key=>removed.push(key)},
    URL, Response
  };
  vm.runInNewContext(script,context);
  let task, response;
  events.install({waitUntil:promise=>{task=promise;}});await task;
  assert.deepEqual(stored,["/tv-offline.html"]);
  events.activate({waitUntil:promise=>{task=promise;}});await task;
  assert.deepEqual(removed,["adminerva-tv-offline-v0"]);
  for(const [path,method,mode] of [["/api/class-tv/feed","POST","cors"],["/api/class-tv/pair","GET","navigate"],
    ["/private.html","GET","navigate"],["/?secret=never","GET","navigate"]]){
    events.fetch({request:{url:origin+path,method,mode},respondWith:()=>assert.fail("unexpected fetch interception")});
  }
  events.fetch({request:{url:origin+"/", method:"GET",mode:"navigate"},respondWith:promise=>{response=promise;}});
  assert.equal(await (await response).text(),"<h1>Offline</h1>");
});

test("the independent manifest points at correctly sized classroom icon files", async () => {
  const manifest = JSON.parse(await readFile(new URL("../apps/adminerva-tv/tv.webmanifest", import.meta.url),"utf8"));
  assert.equal(manifest.id,"/adminerva-classroom-tv");
  for(const icon of manifest.icons) {
    const png=await readFile(new URL("../apps/adminerva-tv"+icon.src,import.meta.url));
    const size=Number(icon.sizes.split("x")[0]);
    assert.equal(png.toString("ascii",12,16),"IHDR");
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[size,size]);
  }
});
