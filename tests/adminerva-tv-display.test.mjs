import {createServer,request as httpRequest} from "node:http";
import {createGateway,gatewayConfig,getIdToken} from "../apps/adminerva-tv/gateway/server.mjs";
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

const gatewayEnv={
 ADMINERVA_TV_GATEWAY_ENABLED:"true",ADMINERVA_TV_GATEWAY_ORIGIN:"https://display.example.invalid",
 ADMINERVA_TV_DISPLAY_UPSTREAM:"https://class-tv-fixture.run.app",
 ADMINERVA_CLASS_TV_PROXY_TOKEN:Buffer.alloc(32,11).toString("base64url"),
 ADMINERVA_TV_SOURCE_HMAC_KEY:Buffer.alloc(32,12).toString("base64url")
};

test("the dedicated gateway is disabled by default and cannot forward to an arbitrary origin",()=>{
 assert.equal(gatewayConfig({}),null);
 assert.equal(gatewayConfig({...gatewayEnv,ADMINERVA_TV_GATEWAY_ENABLED:"false"}),null);
 assert.equal(gatewayConfig({...gatewayEnv,ADMINERVA_TV_DISPLAY_UPSTREAM:"https://other.invalid"}),null);
 assert.equal(gatewayConfig({...gatewayEnv,ADMINERVA_TV_SOURCE_HMAC_KEY:gatewayEnv.ADMINERVA_CLASS_TV_PROXY_TOKEN}),null);
 assert.equal(gatewayConfig(gatewayEnv).host,"display.example.invalid");
});

test("gateway identity uses a fixed metadata service and is reused briefly across forwarding calls",async()=>{
 let reads=0, now=1000;
 const loader=getIdToken("https://class-tv-fixture.run.app",async(url,opts)=>{
  reads++;
  assert.equal(url.hostname,"metadata.google.internal");
  assert.equal(url.searchParams.get("audience"),"https://class-tv-fixture.run.app");
  assert.equal(opts.headers["Metadata-Flavor"],"Google");
  return new Response("fixture.identity.token");
 },()=>now);
 assert.deepEqual(await Promise.all([loader(),loader()]),["fixture.identity.token","fixture.identity.token"]);
 assert.equal(reads,1);
 now+=120001;await loader();
 assert.equal(reads,2);
});

test("gateway serves only dedicated TV assets and injects trusted headers while stripping personal cookies",async()=>{
 const config=gatewayConfig(gatewayEnv);
 let forwarded=[];
 const server=createServer(createGateway({config,invokeToken:async()=>"fixture.id.token",
  requestUpstream:async (url,options)=>{
   forwarded.push({url,options});
   return new Response('{"paired":false}',{headers:{"Content-Type":"application/json","Set-Cookie":"ignored=1"}});
  }}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const send=(path,method="GET",body="",headerOverrides={})=>new Promise((resolve,reject)=>{
  const headers={Host:config.host,"X-Adminerva-TV-Client-IP":"192.0.2.8",...headerOverrides};
  const req=httpRequest({host:"127.0.0.1",port:server.address().port,path,method,headers},res=>{
   let data="";res.on("data",chunk=>{data+=chunk;});res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,data}));
  });req.on("error",reject);req.end(body);
 });
 try {
  assert.equal((await send("/","HEAD")).headers["x-adminerva-tv-origin"],config.origin);
  assert.equal((await send("/gateway/server.mjs")).status,404);
  assert.equal((await send("/","HEAD","",{"X-Adminerva-TV-Client-IP":"bad"})).status,404);
  assert.equal((await send("/","HEAD","",{Host:"personal.example.invalid"})).status,404);
  const body='{"schoolId":"fixture","sectionId":"anselm","yearId":"year-a","pin":"0000000000"}';
  const headers={Origin:config.origin,"Content-Type":"application/json","Content-Length":String(body.length),
    Cookie:"personal=ignore",Authorization:"Bearer browser","X-Adminerva-TV-Proxy":"browser proof",
    "X-Adminerva-TV-Source":"browser-selected","Sec-Fetch-Site":"same-origin"};
  assert.equal((await send("/api/class-tv/pair?pin=hidden","POST",body,headers)).status,404);
  assert.equal((await send("/api/class-tv/pair","POST",body,{...headers,Origin:"https://wrong.invalid"})).status,400);
  assert.equal((await send("/api/class-tv/pair","POST",body,{...headers,"X-Adminerva-TV-Client-IP":["192.0.2.8","192.0.2.1"]})).status,404);
  assert.equal(forwarded.length,0);
  const valid=await send("/api/class-tv/pair","POST",body,headers);
  assert.equal(valid.status,200);
  assert.equal(valid.headers["set-cookie"],undefined);
  assert.equal(valid.headers["cache-control"],"no-store");
  const forwardedHeaders=forwarded[0].options.headers;
  assert.equal(forwarded[0].url,config.upstream+"/api/class-tv/pair");
  assert.equal(forwardedHeaders.Authorization,"Bearer fixture.id.token");
  assert.equal(forwardedHeaders.Cookie,undefined);
  assert.equal(forwardedHeaders["X-Adminerva-TV-Proxy"],config.proxyToken);
  assert.match(forwardedHeaders["X-Adminerva-TV-Source"],/^[\w-]{43}$/);
  assert.notEqual(forwardedHeaders["X-Adminerva-TV-Source"],"browser-selected");
 } finally {await new Promise(resolve=>server.close(resolve));}
});
