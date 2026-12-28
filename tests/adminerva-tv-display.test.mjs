import {issueDeviceCookie,readDeviceCookie} from "../apps/adminerva-tv/gateway/device-session.mjs";
import {createServer,request as httpRequest} from "node:http";
import {createHash,webcrypto} from "node:crypto";
import {createGateway,gatewayConfig,getIdToken} from "../apps/adminerva-tv/gateway/server.mjs";
import vm from "node:vm";
import {verifyDisplayOrigin,checkDisplayOrigin,configureDisplayPwa,checkDisplayRelease,shouldApplyDisplayUpdate,displayReloadGuard} from "../apps/adminerva-tv/pwa.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pairingInput, accessCodeInput, receivedFeed, classroomPoster, fetchClassroomPoster, scheduleMarkers, scheduleCountdown, classroomTimetable, classroomScheduleStatus} from "../apps/adminerva-tv/protocol.mjs";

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

test("the official timetable marks the current and next slots in the school timezone", () => {
  const rows = [{startTime:"10:00",endTime:"11:00"},{startTime:"08:00",endTime:"09:00"},
    {startTime:"10:00",endTime:"10:30"},{startTime:"09:10",endTime:"09:50"}];
  const at = (hour, minute) => Date.UTC(2026,11,10,hour,minute);
  assert.deepEqual(scheduleMarkers(rows,at(0,55),"Asia/Manila"),[null,"Now",null,"Next"]);
  assert.deepEqual(scheduleMarkers(rows,at(1,0),"Asia/Manila"),[null,null,null,"Next"]);
  assert.deepEqual(scheduleMarkers(rows,at(2,0),"Asia/Manila"),["Now",null,"Now",null]);
  assert.deepEqual(scheduleMarkers(rows,at(3,0),"Asia/Manila"),[null,null,null,null]);
  assert.deepEqual(scheduleMarkers(rows,at(3,0),"Invalid/Zone"),[null,null,null,null]);
  assert.equal(receivedFeed(feed,500).displayTimeMs,start);
});

test("dedicated app shell is independent of personal auth and does not store classroom data", async () => {
  const html = await readFile(new URL("../apps/adminerva-tv/index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../apps/adminerva-tv/display.mjs", import.meta.url), "utf8");
  assert.match(html, /id="pin" type="password" inputmode="text"/);
  assert.doesNotMatch(html,/id="locator"/);
  assert.doesNotMatch(html, /firebase|service-worker|adminerva-nav/i);
  assert.match(script, /credentials: "same-origin", redirect: "error", cache: "no-store"/);
  assert.doesNotMatch(script, /innerHTML|sessionStorage/);
});

test("disconnect clears the local screen before the network release and does not retain the token", async () => {
  const script = await readFile(new URL("../apps/adminerva-tv/display.mjs", import.meta.url), "utf8");
  assert.match(script, /reset\("Disconnecting this display…"[\s\S]*?await api\("release", \{\}, controller\)/);
  assert.match(script, /localStorage.setItem\(DISCONNECT_PENDING, "1"\)/);
  assert.doesNotMatch(script, /sessionStorage|sendBeacon/);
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

test("secure TV startup retries only temporary failures and still requires exact origin proof", async () => {
  const location = new URL("https://display.example.invalid/");
  const check = (fetch, target = location) => checkDisplayOrigin({location:target,fetch});
  for (const status of [429,500,502,503,504]) {
    assert.equal(await check(async () => new Response(null,{status})), "retry");
  }
  assert.equal(await check(async () => {throw new Error("network down");}), "retry");
  for (const status of [400,401,403,404]) {
    assert.equal(await check(async () => new Response(null,{status})), "rejected");
  }
  assert.equal(await check(async () => new Response(null)), "rejected");
  assert.equal(await check(async () => new Response(null,{headers:{"X-Adminerva-TV-Origin":"https://wrong.example"}})), "rejected");
  assert.equal(await check(async () => assert.fail("invalid location must not fetch"), new URL("https://display.example.invalid/?other=1")), "rejected");
  assert.equal(await check(async (path,opts) => {
    assert.equal(path,"/");
    assert.equal(opts.method,"HEAD");
    assert.equal(opts.credentials,"omit");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.cache,"no-store");
    assert.ok(opts.signal instanceof AbortSignal);
    return new Response(null,{headers:{"X-Adminerva-TV-Origin":location.origin}});
  }), "verified");
});

test("the TV worker caches only the neutral shell and never intercepts the display API", async () => {
  const script=await readFile(new URL("../apps/adminerva-tv/tv-sw.js",import.meta.url),"utf8");
  const events={}, stored=[], removed=[];
  let navigationStatus = null;
  const origin="https://display.example.invalid";
  const offline=new Response("<h1>Offline</h1>",{headers:{"Content-Type":"text/html"}});
  const context={
    self:{addEventListener:(name,handler)=>{events[name]=handler;},location:{origin}},
    fetch:async (path,request)=>{
      if(path==="/"&&request.method==="HEAD")return new Response(null,{headers:{"X-Adminerva-TV-Origin":origin}});
      if(path==="/tv-offline.html")return offline;
      if(navigationStatus!==null)return new Response("Live response",{status:navigationStatus});
      throw Error("Connection down");
    },
    caches:{open:async()=>({put:async(key)=>stored.push(key),match:async()=>offline}),
      keys:async()=>["adminerva-tv-offline-v0","adminerva-tv-offline-v1","adminerva-tv-offline-v2","personal-app"],delete:async key=>removed.push(key)},
    URL, Response
  };
  vm.runInNewContext(script,context);
  let task, response;
  events.install({waitUntil:promise=>{task=promise;}});await task;
  assert.deepEqual(stored,["/tv-offline.html"]);
  events.activate({waitUntil:promise=>{task=promise;}});await task;
  assert.deepEqual(removed,["adminerva-tv-offline-v0","adminerva-tv-offline-v1"]);
  for(const [path,method,mode] of [["/api/class-tv/feed","POST","cors"],["/api/class-tv/pair","GET","navigate"],
    ["/private.html","GET","navigate"],["/?secret=never","GET","navigate"]]){
    events.fetch({request:{url:origin+path,method,mode},respondWith:()=>assert.fail("unexpected fetch interception")});
  }
  events.fetch({request:{url:origin+"/", method:"GET",mode:"navigate"},respondWith:promise=>{response=promise;}});
  assert.equal(await (await response).text(),"<h1>Offline</h1>");
  for(const status of [503,502,403,429,200]) {
    navigationStatus=status;
    events.fetch({request:{url:origin+"/",method:"GET",mode:"navigate"},respondWith:promise=>{response=promise;}});
    const result=await response;
    assert.equal(result.status,status>=500?200:status);
    assert.equal(status>=500?result:await result.text(),status>=500?offline:"Live response");
  }
  const offlineHtml=await readFile(new URL("../apps/adminerva-tv/tv-offline.html",import.meta.url),"utf8");
  assert.match(offlineHtml,/http-equiv="refresh" content="30;url=\/"/);
  assert.doesNotMatch(offlineHtml,/<script|<iframe|<form/i);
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
 ADMINERVA_TV_SOURCE_HMAC_KEY:Buffer.alloc(32,12).toString("base64url"),
 ADMINERVA_TV_SESSION_KEY:Buffer.alloc(32,13).toString("base64url")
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
  const head=await send("/","HEAD");
  assert.equal(head.headers["x-adminerva-tv-origin"],config.origin);
  assert.match(head.headers["x-adminerva-tv-release"],/^[a-f0-9]{64}$/);
  assert.equal(head.headers["x-adminerva-tv-critical"],"false");
  const shell=await send("/");
  assert.equal(shell.headers["x-adminerva-tv-release"],head.headers["x-adminerva-tv-release"]);
  assert.ok(shell.data.includes('name="adminerva-tv-release" content="'+head.headers["x-adminerva-tv-release"]+'"'));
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

const deviceFixture={deviceId:"a".repeat(22),token:"b".repeat(43),expiresAtMs:start+3600000};
test("the encrypted device cookie is host-bound, authenticated, time-bound and not script-readable",()=>{
 const config=gatewayConfig(gatewayEnv);
 const value={...deviceFixture,schoolId:"fixture",sectionId:"anselm",yearId:"year-a"};
 const cookie=issueDeviceCookie(value,config,start);
 assert.match(cookie,/^__Host-AdminervaTv=.+; Max-Age=3600; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
 assert.ok(!cookie.includes(deviceFixture.token));
 assert.ok(!cookie.includes("anselm"));
 const field=cookie.split(";")[0];
 const {expiresAtMs,...expected}=value;
 assert.deepEqual(readDeviceCookie(field,config,start),expected);
 assert.equal(readDeviceCookie(field,{...config,origin:"https://another.invalid"},start),null);
 assert.equal(readDeviceCookie(field,config,start+3600000),null);
 assert.equal(readDeviceCookie(field+"; "+field,config,start),null);
 const half=Math.floor(field.length/2);
 assert.equal(readDeviceCookie(field.slice(0,half)+(field[half]==="A"?"B":"A")+field.slice(half+1),config,start),null);
});

test("gateway resumes a browser after reload and never returns a raw device credential to it",async()=>{
 const config=gatewayConfig(gatewayEnv);
 const forwarded=[],forwardedHeaders=[];
 let releaseReply = Response.json({released:true});
 const renewedExpiry=start+30*86400000;
 let feedReply={...feed,leaseExpiresAtMs:renewedExpiry};
 const server=createServer(createGateway({config, now:()=>start, invokeToken:async()=>"fixture.id.token",
  requestUpstream:async(url, options)=>{
   forwarded.push(JSON.parse(options.body.toString("utf8")));forwardedHeaders.push(options.headers);
   if (url.endsWith("/release")) return releaseReply.clone();
   const body=url.endsWith("/pair")?{paired:true,...deviceFixture}:feedReply;
   return Response.json(body);
  }}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const send=async(path,value,cookie,extra={})=>new Promise((resolve,reject)=>{
  const body=JSON.stringify(value);
  const headers={Host:config.host,"X-Adminerva-TV-Client-IP":"192.0.2.8",Origin:config.origin,
   "Content-Type":"application/json","Content-Length":String(Buffer.byteLength(body)),...(cookie?{Cookie:cookie}:{}),...extra};
  const req=httpRequest({host:"127.0.0.1",port:server.address().port,path,method:"POST",headers},res=>{
   let data="";res.on("data",chunk=>{data+=chunk;});res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,data}));
  });req.on("error",reject);req.end(body);
 });
 try{
  assert.equal((await send("/api/class-tv/feed",{})).status,403);
  const scope={schoolId:"fixture",sectionId:"anselm",yearId:"year-a"};
  const paired=await send("/api/class-tv/pair",{...scope,pin:"0000000001"});
  assert.equal(paired.status,200);assert.deepEqual(JSON.parse(paired.data),{paired:true});
  const cookie=paired.headers["set-cookie"][0].split(";")[0];
  const resumed=await send("/api/class-tv/feed",{},cookie,{"X-Adminerva-TV-Loaded-Release":"b".repeat(64),"X-Adminerva-TV-Gateway-Release":"browser-spoof","X-Adminerva-TV-Shell-Release":"browser-spoof"});
  assert.equal(resumed.status,200);
  assert.equal(JSON.parse(resumed.data).label,feed.label);
  assert.equal(JSON.parse(resumed.data).leaseExpiresAtMs,undefined);
  const renewedCookie=resumed.headers["set-cookie"][0].split(";")[0];
  assert.equal(readDeviceCookie(renewedCookie,config,start,true).expiresAtMs,renewedExpiry);
  assert.match(forwardedHeaders[1]["X-Adminerva-TV-Gateway-Release"],/^[a-f0-9]{64}$/);
  assert.equal(forwardedHeaders[1]["X-Adminerva-TV-Shell-Release"],"b".repeat(64));
  assert.equal(forwardedHeaders[0]["X-Adminerva-TV-Gateway-Release"],undefined);
  const again=await send("/api/class-tv/feed",{},renewedCookie,{"X-Adminerva-TV-Loaded-Release":"malformed","X-Adminerva-TV-Shell-Release":"a".repeat(64)});
  assert.equal(forwardedHeaders[2]["X-Adminerva-TV-Shell-Release"],undefined);
  assert.equal(again.status,200);assert.equal(again.headers["set-cookie"],undefined);
  feedReply={...feed,leaseExpiresAtMs:start+31*86400000};
  assert.equal((await send("/api/class-tv/feed",{},renewedCookie)).status,503);
  feedReply={...feed,leaseExpiresAtMs:renewedExpiry};
  assert.equal((await send("/api/class-tv/feed",{...scope,token:deviceFixture.token},cookie)).status,400);
  assert.equal((await send("/api/class-tv/pair",{...scope,pin:"0000000001"},cookie)).status,409);
  for (const reply of [Response.json({}, {status:503}), Response.json({released:false})]) {
   releaseReply=reply;
   const unavailable=await send("/api/class-tv/release",{},cookie);
   assert.equal(unavailable.status,503);
   assert.equal(unavailable.headers["set-cookie"],undefined, "The retry credential survives a transient failure");
  }
  releaseReply=Response.json({released:true});
  const released=await send("/api/class-tv/release",{},cookie);
  assert.equal(released.status,200);
  assert.match(released.headers["set-cookie"][0],/Max-Age=0/);
  assert.deepEqual(forwarded[1],{...scope,deviceId:deviceFixture.deviceId,token:deviceFixture.token});
  assert.equal(forwarded.length,7);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test("countdown transitions at the official bell and does not guess overlapping periods", () => {
  const rows = [{startTime:"09:00",endTime:"10:00"},{startTime:"10:05",endTime:"11:00"}];
  const at = (h,m,s=0) => Date.UTC(2026,11,10,h,m,s);
  assert.deepEqual(scheduleCountdown(rows,at(0,59,59),"Asia/Manila"),{kind:"starts",remainingSeconds:1});
  assert.deepEqual(scheduleCountdown(rows,at(1,0),"Asia/Manila"),{kind:"ends",remainingSeconds:3600});
  assert.deepEqual(scheduleCountdown(rows,at(2,0),"Asia/Manila"),{kind:"starts",remainingSeconds:300});
  assert.equal(scheduleCountdown(rows,at(3,0),"Asia/Manila"),null);
  assert.equal(scheduleCountdown([...rows,rows[0]],at(1,0),"Asia/Manila"),null);
  assert.equal(scheduleCountdown(rows,at(1,0),"Invalid/Zone"),null);
});


test("TV release checks reject foreign or malformed releases and omit credentials",async()=>{
 const location=new URL("https://display.example.invalid/");
 const current="a".repeat(64),version="b".repeat(64);
 const reply=(origin,release=version,critical="false")=>({ok:true,headers:new Map([
  ["X-Adminerva-TV-Origin",origin],["X-Adminerva-TV-Release",release],["X-Adminerva-TV-Critical",critical]])});
 const check=fetch=>checkDisplayRelease({location,current,fetch});
 assert.deepEqual(await check(async(path,options)=>{
  assert.equal(path,"/");assert.equal(options.method,"HEAD");assert.equal(options.credentials,"omit");
  assert.equal(options.cache,"no-store");assert.equal(options.redirect,"error");
  return reply(location.origin,version,"true");
 }),{version,available:true,critical:true});
 assert.equal((await check(async()=>reply(location.origin,current))).available,false);
 assert.equal(await check(async()=>reply("https://other.invalid")),null);
 assert.equal(await check(async()=>reply(location.origin,"invalid")),null);
 assert.equal(await check(async()=>{throw Error("offline");}),null);
});
test("TV routine updates wait for a safe break; critical updates never interrupt device operations",()=>{
 const state={critical:false,manual:false,busy:false,offline:false,visible:true,idle:false,
  verifiedGap:false,deferred:false,attempted:false};
 const may=overrides=>shouldApplyDisplayUpdate({...state,...overrides});
 assert.equal(may({}),false);
 assert.equal(may({verifiedGap:true}),true);
 assert.equal(may({idle:true}),true);
 assert.equal(may({verifiedGap:true,deferred:true}),false);
 assert.equal(may({critical:true,deferred:true}),true);
 assert.equal(may({critical:true,busy:true}),false);
 assert.equal(may({critical:true,offline:true}),false);
 assert.equal(may({critical:true,visible:false}),false);
 assert.equal(may({critical:true,attempted:true}),false);
 assert.equal(may({manual:true,attempted:true}),true);
 assert.equal(may({manual:true,busy:true}),false);
});
test("TV reload guard stores only a timestamp and fails safe when storage is blocked",()=>{
 const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
 const first=displayReloadGuard(storage,1000000);
 assert.equal(first.attempted,false);assert.equal(first.record(),true);
 assert.deepEqual([...values.values()],["1000000"]);
 assert.equal(displayReloadGuard(storage,1001000).attempted,true);
 assert.equal(displayReloadGuard(storage,1300000).attempted,false);
 assert.equal(displayReloadGuard({getItem:()=>{throw Error("blocked");}}).attempted,true);
});


test("direct hosting requires an explicit Cloud Run origin and supports both service URL formats",()=>{
 const env={...gatewayEnv,ADMINERVA_TV_TRANSPORT:"cloud-run-direct",
  ADMINERVA_TV_GATEWAY_ORIGIN:"https://tv-123.asia-southeast1.run.app",
  ADMINERVA_TV_DISPLAY_UPSTREAM:"https://fixture-display-abc-as.a.run.app"};
 assert.equal(gatewayConfig(env).transport,"cloud-run-direct");
 assert.equal(gatewayConfig({...env,ADMINERVA_TV_TRANSPORT:"load-balancer"}),null);
 assert.equal(gatewayConfig({...env,ADMINERVA_TV_GATEWAY_ORIGIN:"https://display.example.invalid"}),null);
 assert.equal(gatewayConfig({...env,ADMINERVA_TV_DISPLAY_UPSTREAM:"https://other.invalid"}),null);
 assert.equal(gatewayConfig({...gatewayEnv,ADMINERVA_TV_TRANSPORT:"unknown"}),null);
});


test("direct Cloud Run serves the exact dedicated shell without a load balancer header",async()=>{
 const config=gatewayConfig({...gatewayEnv,ADMINERVA_TV_TRANSPORT:"cloud-run-direct",
  ADMINERVA_TV_GATEWAY_ORIGIN:"https://tv-123.asia-southeast1.run.app"});
 const server=createServer(createGateway({config,invokeToken:async()=>{throw Error("No forwarding expected");}}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 try {
  const result=await new Promise((resolve,reject)=>{
   const req=httpRequest({host:"127.0.0.1",port:server.address().port,path:"/",method:"HEAD",
    headers:{Host:config.host}},res=>{res.resume();res.on("end",()=>resolve({status:res.statusCode,headers:res.headers}));});
   req.on("error",reject);req.end();
  });
  assert.equal(result.status,200);
  assert.equal(result.headers["x-adminerva-tv-origin"],config.origin);
  assert.equal(result.headers["cache-control"],"no-store");
 } finally {await new Promise(resolve=>server.close(resolve));}
});


test("one classroom code preserves leading zeros and accepts formatted digits",()=>{
  assert.deepEqual(accessCodeInput("0012-3456-7890"),{code:"001234567890"});
  assert.deepEqual(accessCodeInput("001234567890"),{code:"001234567890"});
  assert.deepEqual(accessCodeInput("k7m4-x9p2"),{code:"K7M4X9P2"});
  assert.deepEqual(accessCodeInput("K7M4 X9P2"),{code:"K7M4X9P2"});
  assert.deepEqual(accessCodeInput("00000001"),{code:"00000001"});
  for(const value of ["I7M4-X9P2","O7M4-X9P2","L7M4-X9P2","U7M4-X9P2","1234567890","0012-3456-789","0012/3456/7890",123456789012])assert.equal(accessCodeInput(value),null);
});

test("gateway uses only the private upstream resolved scope for code-only pairing",async()=>{
 const config=gatewayConfig(gatewayEnv);
 const scope={schoolId:"fixture",sectionId:"anselm",yearId:"year-a"};
 const forwarded=[];
 let channel={channelType:"classroom",displayMode:"operational_tv"}, failPair=false;
 const server=createServer(createGateway({config,now:()=>start,invokeToken:async()=>"fixture.id.token",
  requestUpstream:async(url,options)=>{
   forwarded.push(JSON.parse(options.body.toString("utf8")));
   if(failPair) throw new DOMException("fixture private detail","TimeoutError");
   return Response.json(url.endsWith("/pair")?{paired:true,...scope,...deviceFixture,...channel}:{...feed,...channel});
  }}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const send=(path,value,cookie)=>new Promise((resolve,reject)=>{
  const body=JSON.stringify(value);
  const req=httpRequest({host:"127.0.0.1",port:server.address().port,path,method:"POST",
   headers:{Host:config.host,"X-Adminerva-TV-Client-IP":"192.0.2.8",Origin:config.origin,
    "Content-Type":"application/json","Content-Length":String(Buffer.byteLength(body)),...(cookie?{Cookie:cookie}:{})}},res=>{
   let data="";res.on("data",chunk=>data+=chunk);res.on("end",()=>resolve({status:res.statusCode,data,headers:res.headers}));
  });req.on("error",reject);req.end(body);
 });
 try{
   failPair=true;
   const failed=await send("/api/class-tv/pair",{code:"001234567890"});
   assert.equal(failed.status,503);
   assert.equal(failed.headers["set-cookie"],undefined);
   assert.deepEqual(JSON.parse(failed.data),{error:"Display unavailable"});
   failPair=false;
   channel={channelType:"finance",displayMode:"kiosk"};
   const denied=await send("/api/class-tv/pair",{code:"001234567890"});
   assert.equal(denied.status,503);
   assert.equal(denied.headers["set-cookie"],undefined);
   channel={channelType:"classroom",displayMode:"operational_tv"};
   const paired=await send("/api/class-tv/pair",{code:"K7M4X9P2"});
   assert.equal(paired.status,200);
   assert.deepEqual(JSON.parse(paired.data),{paired:true});
   const cookie=paired.headers["set-cookie"][0].split(";")[0];
   assert.deepEqual(readDeviceCookie(cookie,config,start),{...scope,deviceId:deviceFixture.deviceId,token:deviceFixture.token});
   assert.equal(readDeviceCookie(cookie,config,start,true).channelType,"classroom");
   assert.equal(readDeviceCookie(cookie,config,start,true).displayMode,"operational_tv");
   assert.equal(issueDeviceCookie({...scope,...deviceFixture,channelType:"finance",displayMode:"kiosk"},config,start),null);
   assert.equal((await send("/api/class-tv/feed",{},cookie)).status,200);
   assert.deepEqual(forwarded[0],{code:"001234567890"});
   assert.ok(forwarded.some(row=>row.code==="K7M4X9P2"));
   channel={channelType:"clinic",displayMode:"information_tv"};
   const wrongFeed=await send("/api/class-tv/feed",{},cookie);
   assert.equal(wrongFeed.status,503);
   assert.deepEqual(JSON.parse(wrongFeed.data),{error:"Display unavailable"});
 }finally{await new Promise(resolve=>server.close(resolve));}
});


test("classroom feed refuses unsupported or partially typed channels",()=>{
 assert.equal(receivedFeed(feed,0).channelType,"classroom");
 assert.equal(receivedFeed({...feed,channelType:"classroom",displayMode:"operational_tv"},0).displayMode,"operational_tv");
 for (const channel of [{channelType:"finance",displayMode:"kiosk"},{channelType:"classroom",displayMode:"information_tv"},{channelType:"classroom"},{displayMode:"operational_tv"},{channelType:null,displayMode:null}]) assert.equal(receivedFeed({...feed,...channel},0),null);
});


test("lobby feed projection is typed, fresh and excludes private data",()=>{
 const lobby={channelType:"lobby",displayMode:"information_tv",label:"Entrance",schoolName:"Fixture school",date:"2026-12-10",
  timeZone:"Asia/Manila",serverNow:start,validUntil:start+20000,itemState:"unavailable",items:[],token:"private",attendance:{total:99}};
 const parsed=receivedFeed(lobby,500);
 assert.equal(parsed.ttlMs,19500);assert.equal(parsed.schoolName,"Fixture school");assert.equal(parsed.token,undefined);assert.equal(parsed.attendance,undefined);
 for(const bad of [{...lobby,displayMode:"interactive_kiosk"},{...lobby,schoolName:""},{...lobby,timeZone:"fake/zone"},{...lobby,itemState:"ready",items:[{title:"unreviewed"}]},{...lobby,items:[{title:"unreviewed"}]}])assert.equal(receivedFeed(bad,0),null);
 const item={title:"Visitor notice",body:"Welcome.",visibleUntil:start+20000,actorUid:"private"};
 assert.deepEqual(receivedFeed({...lobby,itemState:"ready",items:[item]},0).items,[{title:item.title,body:item.body,visibleUntil:item.visibleUntil}]);
 assert.equal(receivedFeed({...lobby,itemState:"ready",items:[{...item,visibleUntil:start+1000}]},0),null);
 assert.equal(receivedFeed({...lobby,itemState:"ready",items:Array(13).fill(item)},0),null);
 assert.equal(receivedFeed(lobby,20000),null);
});

test("gateway preserves typed lobby cookies and rejects wrong feeds and mixed scopes",async()=>{
 const config=gatewayConfig(gatewayEnv),scope={schoolId:"fixture",channelId:"a".repeat(32),channelType:"lobby",displayMode:"information_tv"};
 const lobby={channelType:"lobby",displayMode:"information_tv",label:"Entrance",schoolName:"Fixture school",date:"2026-12-10",
 timeZone:"Asia/Manila",serverNow:start,validUntil:start+20000,itemState:"unavailable",items:[],privateField:"must not leak"};
 const credential={...scope,...deviceFixture};
 assert.equal(issueDeviceCookie({...credential,sectionId:"anselm"},config,start),null);
 assert.equal(issueDeviceCookie({...credential,displayMode:"interactive_kiosk"},config,start),null);
 let reply=lobby;const forwarded=[];
 const server=createServer(createGateway({config,now:()=>start,invokeToken:async()=>"fixture.id.token",
  requestUpstream:async(url,options)=>{
   forwarded.push(JSON.parse(options.body.toString("utf8")));
   return Response.json(url.endsWith("/pair")?{paired:true,...credential}:url.endsWith("/release")?{released:true}:reply);
 }}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const send=(path,value,cookie)=>new Promise((resolve,reject)=>{
  const body=JSON.stringify(value);
  const req=httpRequest({host:"127.0.0.1",port:server.address().port,path,method:"POST",
   headers:{Host:config.host,"X-Adminerva-TV-Client-IP":"192.0.2.8",Origin:config.origin,
    "Content-Type":"application/json","Content-Length":String(Buffer.byteLength(body)),...(cookie?{Cookie:cookie}:{})}},res=>{
   let data="";res.on("data",chunk=>data+=chunk);res.on("end",()=>resolve({status:res.statusCode,data,headers:res.headers}));
  });req.on("error",reject);req.end(body);
 });
 try{
  const paired=await send("/api/class-tv/pair",{code:"K7M4X9P2"});assert.equal(paired.status,200);
  assert.deepEqual(JSON.parse(paired.data),{paired:true});
  const cookie=paired.headers["set-cookie"][0].split(";")[0];
  const expected={...scope,deviceId:deviceFixture.deviceId,token:deviceFixture.token};
  assert.deepEqual(readDeviceCookie(cookie,config,start),expected);
  const loaded=await send("/api/class-tv/feed",{},cookie);assert.equal(loaded.status,200);
  assert.equal(JSON.parse(loaded.data).schoolName,"Fixture school");assert.ok(!loaded.data.includes("must not leak"));assert.ok(!loaded.data.includes(deviceFixture.token));
  assert.deepEqual(forwarded[1],expected);
  reply={...lobby,itemState:"ready",items:[{title:"Visitor notice",body:"Welcome.",visibleUntil:start+20000,actorUid:"must not leak"}]};
  const publicFeed=await send("/api/class-tv/feed",{},cookie);assert.equal(publicFeed.status,200);assert.ok(!publicFeed.data.includes("must not leak"));assert.deepEqual(JSON.parse(publicFeed.data).items,[{title:"Visitor notice",body:"Welcome.",visibleUntil:start+20000}]);
  reply={...lobby,channelType:"finance"};assert.equal((await send("/api/class-tv/feed",{},cookie)).status,503);
  reply=feed;assert.equal((await send("/api/class-tv/feed",{},cookie)).status,503);
  assert.equal((await send("/api/class-tv/feed",{schoolId:"foreign"},cookie)).status,400);
  const released=await send("/api/class-tv/release",{},cookie);assert.equal(released.status,200);
  assert.match(released.headers["set-cookie"][0],/Max-Age=0/);
 }finally{await new Promise(resolve=>server.close(resolve));}
});


test("lobby appearance presets and rotation are validated and deterministic",async()=>{
 const {lobbyPresentation,lobbyPage}=await import("../apps/adminerva-tv/protocol.mjs");
 const settings=lobbyPresentation({welcome:"Welcome to school",theme:"forest",layout:"spotlight",rotationSeconds:10,privateField:"hidden"});
 assert.deepEqual(settings,{welcome:"Welcome to school",theme:"forest",layout:"spotlight",rotationSeconds:10});
 for(const bad of [{theme:"url(https://example.test)"},{layout:"custom"},{rotationSeconds:9},{welcome:""}])assert.equal(lobbyPresentation({...settings,...bad}),null);
 const items=[1,2,3,4];assert.deepEqual(lobbyPage(items,settings,0),{items:[1],page:0,pages:4});assert.deepEqual(lobbyPage(items,settings,10000),{items:[2],page:1,pages:4});assert.deepEqual(lobbyPage(items,{...settings,layout:"board"},10000),{items:[4],page:1,pages:2});
});


test("public school logo protocol allows bounded JPEG only and strips private metadata",async()=>{
 const {publicSchoolLogo}=await import("../apps/adminerva-tv/protocol.mjs");
 const logo={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="};
 assert.deepEqual(publicSchoolLogo({...logo,actorUid:"private"}),logo);
 assert.equal(publicSchoolLogo({...logo,mime:"image/svg+xml"}),null);
 assert.equal(publicSchoolLogo({url:"https://example.invalid"}),null);
 assert.equal(publicSchoolLogo({...logo,base64:"A".repeat(22000)}),null);
});


test("department information sessions retain exact type and reject private operational modes",async()=>{
 const {informationScope,receivedLobbyFeed}=await import("../apps/adminerva-tv/protocol.mjs");
 const config=gatewayConfig(gatewayEnv),scope={schoolId:"fixture",channelId:"a".repeat(32),channelType:"finance",displayMode:"information_tv"};
 const credential={...scope,...deviceFixture};const cookie=issueDeviceCookie(credential,config,start);
 assert.ok(cookie);assert.deepEqual(readDeviceCookie(cookie.split(";")[0],config,start),{...scope,deviceId:deviceFixture.deviceId,token:deviceFixture.token});
 assert.deepEqual(informationScope(scope),scope);
 for(const bad of [{...scope,channelType:"clinic"},{...scope,channelType:"guidance"},{...scope,channelType:"custom"},{...scope,displayMode:"operational_tv"},{...scope,sectionId:"fixture"}])assert.equal(informationScope(bad),null);
 const reply={channelType:"finance",displayMode:"information_tv",label:"Cashier",schoolName:"Fixture school",date:"2026-12-10",timeZone:"Asia/Manila",serverNow:start,validUntil:start+20000,itemState:"ready",items:[],balance:12345,studentName:"private"};
 const projected=receivedLobbyFeed(reply,0);assert.equal(projected.channelType,"finance");assert.equal(projected.balance,undefined);assert.equal(projected.studentName,undefined);
});


test("public event and service projection strips private fields and bounds status freshness",()=>{
 const event={startsAt:start+10000,endsAt:start+40000};
 const item={title:"Public event",body:"Visitors welcome",visibleUntil:start+30000,event:{...event,ownerUid:"private"}};
 const serviceInfo={hours:"Weekdays",instructions:"Visit counter",status:"open",statusUntil:start+20000};
 const reply={channelType:"finance",displayMode:"information_tv",label:"Cashier",schoolName:"Fixture school",date:"2026-12-10",timeZone:"Asia/Manila",serverNow:start,validUntil:start+20000,itemState:"ready",items:[item],serviceInfo:{...serviceInfo,accountId:"private"}};
 const result=receivedFeed(reply,0);assert.deepEqual(result.items,[{...item,event}]);assert.deepEqual(result.serviceInfo,serviceInfo);
 assert.equal(receivedFeed({...reply,serviceInfo:{...serviceInfo,statusUntil:start+1000}},0).serviceInfo,null);
 assert.equal(receivedFeed({...reply,items:[{...item,event:{...event,endsAt:start+1000}}]},0),null);
});


test("anonymous queue projection permits only eligible information channels and excludes private ticket state",()=>{
 const queue={current:"Q001",waitingCount:4,expiresAt:start+30000};
 const reply={channelType:"finance",displayMode:"information_tv",label:"Cashier",schoolName:"Fixture school",date:"2026-12-10",timeZone:"Asia/Manila",serverNow:start,validUntil:start+20000,itemState:"ready",items:[],queue:{...queue,sessionId:"private",waiting:[2,3,4,5],actorUid:"private"}};
 assert.deepEqual(receivedFeed(reply,0).queue,queue);
 for(const bad of [{...queue,current:"Q000"},{...queue,current:"Student A"},{...queue,waitingCount:51},{...queue,expiresAt:start+1000}])assert.equal(receivedFeed({...reply,queue:bad},0).queue,null);
 assert.equal(receivedFeed({...reply,channelType:"lobby"},0).queue,null);
 assert.equal(receivedFeed({...reply,channelType:"faculty"},0).queue,null);
});

test("classroom school notices project only public safe fields and malformed optional panel fails closed",()=>{
 const item={title:"School event",body:"Public event",visibleUntil:feed.validUntil,event:{startsAt:start+30000,endsAt:start+60000},authorUid:"not projected"};
 const good=receivedFeed({...feed,schoolNoticeState:"ready",schoolNotices:[item]},0);
 assert.equal(good.schoolNoticeState,"ready");
 assert.deepEqual(good.schoolNotices,[{title:item.title,body:item.body,visibleUntil:item.visibleUntil,event:item.event}]);
 assert.equal(receivedFeed(feed,0).schoolNoticeState,"unavailable");
 for(const bad of [{...item,visibleUntil:start},{...item,event:{startsAt:0,endsAt:1}},{...item,title:"" }]){
   const projected=receivedFeed({...feed,schoolNoticeState:"ready",schoolNotices:[bad]},0);
   assert.deepEqual(projected.schoolNotices,[]);assert.equal(projected.schoolNoticeState,"unavailable");
 }
});


test("classroom timetable distinguishes closure, gaps, overlap and unknown data",()=>{
  const rows=[{startTime:"10:00",endTime:"11:00",subject:"Second"},{startTime:"09:00",endTime:"09:50",subject:"First"}];
  const at=(h,m=0)=>Date.UTC(2026,11,10,h,m);
  const zone="Asia/Manila";
  const table=(attendance="not_recorded",scheduleState="ready",schedule=rows)=>classroomTimetable({attendance:{state:attendance},scheduleState,schedule});
  const status=(model,h,m)=>classroomScheduleStatus(model,at(h,m),zone);
  assert.deepEqual(table().rows.map(r=>r.subject),["First","Second"]);
  assert.equal(status(table(),0,50).kind,"before");
  assert.equal(status(table(),1,0).kind,"instruction");
  assert.equal(status(table(),1,50).kind,"gap");
  assert.equal(status(table(),1,50).countdown.remainingSeconds,600);
  assert.equal(status(table(),3,0).kind,"finished");
  assert.equal(status(table("not_scheduled"),1,0).kind,"instruction");
  assert.equal(status(table("not_recorded","unavailable"),1,0).kind,"unavailable");
  assert.equal(status(table("not_recorded","ready",[]),1,0).kind,"empty");
  assert.deepEqual(table("closed"),{state:"closed",rows:[]});
  assert.equal(status(table("closed"),1,0).countdown,null);
  assert.equal(status(table("closed"),1,0).kind,"closed");
  const overlap=table("official","ready",[...rows,{startTime:"09:10",endTime:"09:30",subject:"Conflict"}]);
  assert.equal(status(overlap,1,15).kind,"overlap");
  assert.equal(status(overlap,1,15).countdown,null);
  assert.equal(classroomScheduleStatus(table(),at(1), "Invalid/Zone").kind,"unavailable");
});


test("classroom theme is an allowlisted display preset",()=>{
 const base={label:"Class",date:"2026-12-13",timeZone:"Asia/Manila",serverNow:1000,validUntil:30000,scheduleState:"ready",itemState:"ready",schedule:[],items:[]};
 assert.equal(receivedFeed({...base,classroomTheme:"forest"},0).classroomTheme,"forest");
 assert.equal(receivedFeed({...base,classroomTheme:"url(https://evil.invalid)"},0).classroomTheme,"midnight");
 assert.equal(receivedFeed(base,0).classroomTheme,"midnight");
 assert.equal(receivedFeed(base,0).classroomLayout,"standard");
 assert.equal(receivedFeed({...base,classroomLayout:"bulletin"},0).classroomLayout,"bulletin");
 assert.equal(receivedFeed(base,0).classroomEffects,false);
 assert.equal(receivedFeed(base,0).classroomReadingSize,"standard");
 assert.equal(receivedFeed(base,0).classroomShowAttendance,true);
 const attendance={state:"official",total:3,present:2,absent:1,late:0,excused:0,unmarked:0};
 assert.equal(receivedFeed({...base,attendance},0).attendance.total,3);
 for(const hidden of [false,"false",null]){
   const feed=receivedFeed({...base,attendance,classroomShowAttendance:hidden},0);
   assert.equal(feed.classroomShowAttendance,false);
   assert.deepEqual(feed.attendance,{state:"unavailable"});
 }
 assert.deepEqual(receivedFeed({...base,attendance:{state:"closed"},classroomShowAttendance:false},0).attendance,{state:"closed"});
 assert.equal(receivedFeed({...base,classroomReadingSize:"large"},0).classroomReadingSize,"large");
 assert.equal(receivedFeed({...base,classroomReadingSize:"arbitrary"},0).classroomReadingSize,"standard");
 assert.equal(receivedFeed({...base,classroomLayout:"timetable",classroomEffects:true},0).classroomLayout,"timetable");
 assert.equal(receivedFeed({...base,classroomLayout:"timetable",classroomEffects:true},0).classroomEffects,true);
 assert.equal(receivedFeed({...base,classroomLayout:"arbitrary",classroomEffects:"true"},0).classroomLayout,"standard");
 assert.equal(receivedFeed({...base,classroomEffects:"true"},0).classroomEffects,false);
});


test("optional classroom branding is raster-only and defaults to neutral identity",()=>{
 const base={label:"Class",date:"2026-12-13",timeZone:"Asia/Manila",serverNow:1000,validUntil:30000,scheduleState:"ready",itemState:"ready",schedule:[],items:[]};
 const logo={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="};
 assert.equal(receivedFeed(base,0).schoolName,"");assert.equal(receivedFeed(base,0).schoolLogo,null);
 const approved=receivedFeed({...base,schoolName:"FS",schoolLogo:{...logo,actorUid:"private"}},0);
 assert.equal(approved.schoolName,"FS");assert.deepEqual(approved.schoolLogo,logo);
 const bad=receivedFeed({...base,schoolName:"x".repeat(61),schoolLogo:{url:"https://example.invalid"}},0);
 assert.equal(bad.schoolName,"");assert.equal(bad.schoolLogo,null);
});


test("gateway media is separately gated and only forwards exact cookie-bound requests and bounded verified JPEG",async()=>{
 const config=gatewayConfig({...gatewayEnv,ADMINERVA_TV_GATEWAY_MEDIA_ENABLED:"true"});
 assert.equal(gatewayConfig(gatewayEnv).mediaEnabled,false);assert.equal(config.mediaEnabled,true);
 const scope={schoolId:"fixture",sectionId:"anselm",yearId:"year-a"};
 const cookie=issueDeviceCookie({...scope,...deviceFixture},config,start).split(";")[0];
 const infoCookie=issueDeviceCookie({schoolId:"fixture",channelId:"a".repeat(32),channelType:"lobby",displayMode:"information_tv",...deviceFixture},config,start).split(";")[0];
 const bytes=Buffer.from([255,216,1,2,255,217]),assetId=createHash("sha256").update(bytes).digest("hex");
 const value={itemId:"notice",revision:2,assetId};let time=start,forwarded=[],variant="ok";
 const server=createServer(createGateway({config,now:()=>time,invokeToken:async()=>"fixture.id.token",requestUpstream:async(url,options)=>{
  forwarded.push({url,body:JSON.parse(options.body.toString()),headers:options.headers});
  const headers={"Content-Type":"image/jpeg","Content-Length":String(bytes.length),"X-Adminerva-TV-Media-Digest":assetId,"X-Adminerva-TV-Media-Ttl-Ms":"20000","Set-Cookie":"ignored=1"};
  if(variant==="denied")return Response.json({error:"Unavailable"},{status:403});
  if(variant==="missing")return Response.json({error:"Unavailable"},{status:404});
  if(variant==="digest")headers["X-Adminerva-TV-Media-Digest"]="a".repeat(64);
  if(variant==="length")headers["Content-Length"]="999999";
  if(variant==="ttl")headers["X-Adminerva-TV-Media-Ttl-Ms"]="30001";
  return new Response(variant==="corrupt"?Buffer.from([255,216,3,4,255,217]):bytes,{headers});
 }}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const send=(data=value,session=cookie,extra={})=>new Promise((resolve,reject)=>{
  const body=JSON.stringify(data),headers={Host:config.host,"X-Adminerva-TV-Client-IP":"192.0.2.8",Origin:config.origin,"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(body)),...(session?{Cookie:session}:{}),...extra};
  const req=httpRequest({host:"127.0.0.1",port:server.address().port,path:"/api/class-tv/media",method:"POST",headers},res=>{
   const chunks=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,bytes:Buffer.concat(chunks)}));
  });req.on("error",reject);req.end(body);
 });
 try{
  assert.equal((await send(value,null)).status,403);
  assert.equal((await send(value,infoCookie)).status,404);
  for(const data of [{...value,schoolId:"foreign"},{...value,token:"fake"},{...value,revision:0},{...value,assetId:"bad"},{...value,url:"https://example.invalid"}])assert.equal((await send(data)).status,400);
  assert.equal((await send(value,cookie,{Origin:"https://foreign.invalid"})).status,400);assert.equal(forwarded.length,0);
  const good=await send();assert.equal(good.status,200);assert.deepEqual(good.bytes,bytes);
  assert.equal(good.headers["cache-control"],"no-store");assert.equal(good.headers["set-cookie"],undefined);
  assert.equal(good.headers["x-adminerva-tv-media-digest"],assetId);assert.ok(Number(good.headers["x-adminerva-tv-media-ttl-ms"])<=20000);
  assert.deepEqual(forwarded[0].body,{...scope,deviceId:deviceFixture.deviceId,token:deviceFixture.token,...value});
  assert.equal(forwarded[0].headers.Cookie,undefined);assert.equal(forwarded[0].headers["X-Adminerva-TV-Gateway-Release"],undefined);
  for(const bad of ["digest","length","ttl","corrupt","denied","missing"]){variant=bad;const result=await send();assert.equal(result.status,bad==="denied"?403:bad==="missing"?404:503);assert.equal(result.headers["set-cookie"],undefined);}
  variant="ok";for(let i=0;i<5;i++)assert.equal((await send()).status,200);
  assert.equal(forwarded.length,12);assert.equal((await send()).status,429);assert.equal(forwarded.length,12);
  time+=60000;assert.equal((await send()).status,200);
 }finally{await new Promise(resolve=>server.close(resolve));}
});


test("optional classroom poster projection is bounded and fetch checks exact bytes without credentials",async()=>{
 const bytes=Buffer.from([255,216,1,2,255,217]),assetId=createHash("sha256").update(bytes).digest("hex");
 const poster={itemId:"notice",revision:2,assetId,title:"Poster",byteLength:bytes.length,width:32,height:32,visibleUntil:feed.validUntil};
 assert.deepEqual(receivedFeed({...feed,poster},0).poster,poster);
 for(const bad of [{revision:0},{assetId:"bad"},{width:9999},{visibleUntil:feed.validUntil-1},{byteLength:131073}])assert.equal(receivedFeed({...feed,poster:{...poster,...bad}},0).poster,undefined);
 assert.equal(receivedFeed({...feed,itemState:"unavailable",poster},0).poster,undefined);
 assert.equal(classroomPoster({...poster,url:"https://example.invalid"},feed.validUntil).url,undefined);
 const headers={"Content-Type":"image/jpeg","Content-Length":String(bytes.length),"X-Adminerva-TV-Media-Digest":assetId,"X-Adminerva-TV-Media-Ttl-Ms":"10000"};
 const result=await fetchClassroomPoster(poster,{crypto:webcrypto,fetch:async(url,options)=>{
   assert.equal(url,"/api/class-tv/media");assert.equal(options.cache,"no-store");assert.deepEqual(JSON.parse(options.body),{itemId:"notice",revision:2,assetId});return new Response(bytes,{headers});
 }});
 assert.equal(result.src,"data:image/jpeg;base64,"+bytes.toString("base64"));assert.equal(result.ttlMs,10000);
 assert.equal(await fetchClassroomPoster(poster,{crypto:webcrypto,fetch:async()=>new Response(Buffer.from([255,216,3,4,255,217]),{headers})}),null);
 assert.equal(await fetchClassroomPoster(poster,{crypto:webcrypto,fetch:async()=>new Response(Buffer.alloc(10),{headers})}),null);
 assert.equal(await fetchClassroomPoster(poster,{crypto:webcrypto,fetch:async()=>new Response(bytes,{headers:{...headers,"X-Adminerva-TV-Media-Ttl-Ms":"30001"}})}),null);
 const controller=new AbortController();controller.abort();assert.equal(await fetchClassroomPoster(poster,{signal:controller.signal,fetch:()=>{throw Error("must not fetch")}}),null);
});


test("Info TV headlines reuse approved notice expiry and existing rotation settings",async()=>{
 const {lobbyHeadline}=await import("../apps/adminerva-tv/protocol.mjs");
 const rows=[{title:"First",visibleUntil:30000},{title:"Second",visibleUntil:60000}];
 const settings={rotationSeconds:10};
 const first=lobbyHeadline(rows,settings,0);assert.equal(first.title,"First");
 assert.equal(lobbyHeadline(rows,settings,10000).title,"Second");
 assert.equal(lobbyHeadline(rows,settings,10000,first).title,"First");
 assert.equal(lobbyHeadline(rows,settings,30000,first).title,"Second");
 assert.equal(lobbyHeadline([rows[1]],settings,10000,first).title,"Second");
 assert.equal(lobbyHeadline(rows,settings,60000),null);
 assert.equal(lobbyHeadline([{title:"Invalid",visibleUntil:undefined}],settings,0),null);
});
