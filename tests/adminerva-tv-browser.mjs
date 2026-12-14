// Real Chromium against the checked-in display and gateway. HTTPS, upstream,
// credentials and classroom content all stay in this isolated local fixture.
import assert from "node:assert/strict";
import {createHash, X509Certificate} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:https";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium} from "playwright";
import {createGateway, gatewayConfig} from "../apps/adminerva-tv/gateway/server.mjs";

const tmp = await mkdtemp(join(tmpdir(), "adminerva-tv-browser-"));
const key = join(tmp, "key");
const cert = join(tmp, "cert");
const upstream = "https://class-tv-fixture.run.app";
const cookieName = "__Host-AdminervaTv";
const scope = {schoolId:"fixture-school", sectionId:"fixture-section", yearId:"fixture-year"};
const pin = "K7M4X9P2";
const token = Buffer.alloc(32, 4).toString("base64url");
const literalNotice = "<strong>Bring paper</strong>";
const json = (value, status = 200) => Response.json(value, {status});
let server, browser, gateway;
let active = false, failNextFeed = false, shortFeed = false, dedicated = true, closedDay = false;
let leaseExpiry = 0, activeChannel="classroom";
const lobbyScope={schoolId:scope.schoolId,channelId:"a".repeat(32),channelType:"lobby",displayMode:"information_tv"};
const lobbyCode="R8T3W6N5";
let releaseCalls = 0, originOffline = false, failRelease = false, feedCalls = 0;
const posterBytes=Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q==","base64"),posterDigest=createHash("sha256").update(posterBytes).digest("hex");
let posterEnabled=true,posterDenied=false,posterDelay=0,mediaCalls=0;
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
    "-days", "1", "-keyout", key, "-out", cert], {stdio:"ignore"});
  const certificate = await readFile(cert);
  const spki = createHash("sha256").update(new X509Certificate(certificate).publicKey.export({type:"spki",format:"der"})).digest("base64");
  server = createServer({key:await readFile(key), cert:certificate}, (req, res) => {
    if (originOffline) return req.socket.destroy();
    if (!dedicated && req.url === "/" && req.method === "HEAD") {
      res.writeHead(200);
      res.end();
      return;
    }
    // Simulate the fixture's localhost perimeter, not a production LB.
    req.headers["x-adminerva-tv-client-ip"] = "127.0.0.1";
    req.headersDistinct["x-adminerva-tv-client-ip"] = ["127.0.0.1"];
    void gateway(req,res);
  });
  await new Promise((done,reject) => {
    server.once("error", reject);
    server.listen(0,"127.0.0.1",done);
  });
  const origin = "https://127.0.0.1:" + server.address().port;
  const config = gatewayConfig({
    ADMINERVA_TV_GATEWAY_ENABLED:"true", ADMINERVA_TV_GATEWAY_MEDIA_ENABLED:"true", ADMINERVA_TV_GATEWAY_ORIGIN:origin,
    ADMINERVA_TV_DISPLAY_UPSTREAM:upstream,
    ADMINERVA_CLASS_TV_PROXY_TOKEN:Buffer.alloc(32, 1).toString("base64url"),
    ADMINERVA_TV_SOURCE_HMAC_KEY:Buffer.alloc(32, 2).toString("base64url"),
    ADMINERVA_TV_SESSION_KEY:Buffer.alloc(32, 3).toString("base64url")
  });
  gateway = createGateway({config, invokeToken:async () => "fixture.identity.only", requestUpstream:async (url, init) => {
    assert.ok(url.startsWith(upstream + "/api/class-tv/"));
    const input = JSON.parse(init.body);
    const action = new URL(url).pathname.split("/").at(-1);
    if (action === "pair") {
      if (![JSON.stringify({code:pin}),JSON.stringify({code:lobbyCode})].includes(JSON.stringify(input))) return json({paired:false});
      activeChannel=input.code===lobbyCode?"lobby":"classroom";
      active = true;
      leaseExpiry = Date.now()+30*86400000;
      return json({paired:true, ...(activeChannel==="lobby"?lobbyScope:scope), deviceId:Buffer.alloc(16, 5).toString("base64url"), token, expiresAtMs:Date.now()+120_000});
    }
    if (!active || input.token !== token) return json({},403);
    if(activeChannel==="lobby"&&!Object.entries(lobbyScope).every(([key,value])=>input[key]===value))return json({},403);
    if (action === "release") {
      if (failRelease) return json({},503);
      releaseCalls++;
      active = false;
      return json({released:true});
    }
    if(action==="media"){
      mediaCalls++;if(posterDelay)await new Promise(resolve=>setTimeout(resolve,posterDelay));
      if(posterDenied||!posterEnabled||activeChannel!=="classroom"||input.itemId!=="fixture-poster"||input.revision!==2||input.assetId!==posterDigest)return json({},404);
      return new Response(posterBytes,{headers:{"Content-Type":"image/jpeg","Content-Length":String(posterBytes.length),"X-Adminerva-TV-Media-Digest":posterDigest,"X-Adminerva-TV-Media-Ttl-Ms":"20000"}});
    }
    assert.equal(action,"feed");
    feedCalls++;
    if (failNextFeed) return json({},503);
    const serverNow = Date.UTC(2026,11,10,0,30);
    const validUntil = serverNow + (shortFeed ? 1800 : 30000);
    if(activeChannel==="lobby")return json({channelType:"lobby",displayMode:"information_tv",label:"Fixture lobby",schoolName:"Fixture institution",schoolShortName:"FI",schoolLogo:{mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="},date:"2026-12-10",timeZone:"Asia/Manila",serverNow,validUntil,leaseExpiresAtMs:leaseExpiry,itemState:"ready",serviceInfo:{hours:"Weekdays, 8 AM–4 PM",instructions:"Ask at the reception desk.",status:"open",statusUntil:validUntil},items:[{title:"Visitor notice",body:"Welcome to our school.",visibleUntil:validUntil,event:{startsAt:serverNow+3600000,endsAt:serverNow+7200000}}]});
    return json({label:"Fixture classroom",schoolName:"Fixture school",schoolLogo:{mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCJAUk0AAAAAB//2Q=="},date:"2026-12-10",timeZone:"Asia/Manila",
      serverNow,validUntil,leaseExpiresAtMs:leaseExpiry,scheduleState:"ready",itemState:"ready",
      ...(posterEnabled?{poster:{itemId:"fixture-poster",revision:2,assetId:posterDigest,title:"Fixture approved poster",byteLength:posterBytes.length,width:32,height:32,visibleUntil:validUntil}}:{}),
      attendance:closedDay?{state:"closed"}:{state:"provisional",total:3,present:2,late:0,absent:1,excused:0,unmarked:0},
      prayers:{opening:{title:"Fixture opening prayer",text:"Read together.\nAmen."}},
       classroomTheme:"forest",schoolNoticeState:"ready",schoolNotices:[{title:"School event fixture",body:"Public event",visibleUntil:validUntil,event:{startsAt:serverNow+60000,endsAt:serverNow+120000}}],
      schedule:[{startTime:"08:00",endTime:"09:00",subject:"Fixture programming"},
        {startTime:"09:10",endTime:"10:00",subject:"Fixture illustration"}],
      items:[{kind:"reminder",title:"Fixture supplies",body:literalNotice,visibleUntil:validUntil},
        {kind:"announcement",title:"First announcement",body:"<em>First notice</em>",visibleUntil:validUntil},
        {kind:"announcement",title:"Second announcement",body:"Second notice",visibleUntil:validUntil}]});
  }});

  browser = await chromium.launch({headless:true,
    args:["--disable-dev-shm-usage","--ignore-certificate-errors-spki-list=" + spki]});
  for (const [width,height] of [[320,740],[1920,1080]]) {
    const context = await browser.newContext({viewport:{width,height}});
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const board = page.locator("#board");
    const pressStart = async value => {
      await page.getByLabel("Display access code").fill(value);
      await page.getByRole("button",{name:"Start display"}).click();
    };
    const fits = async () => assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 1), "Horizontal overflow at " + width);
    await page.goto(origin + "/");
    await page.getByLabel("Display access code").waitFor();
    assert.equal(await page.locator("#locator").count(),0);
    await fits();
    await pressStart("000000000000");
    await page.getByText("Could not pair this display.",{exact:false}).waitFor();
    assert.equal(await page.getByLabel("Display access code").inputValue(),"");
    await pressStart("k7m4-x9p2");
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    await page.locator("#classroom-school-logo").waitFor({state:"visible"});
    await page.locator("#class-poster").waitFor({state:"visible"});
    assert.equal(await page.locator("#class-poster-image").evaluate(el=>el.naturalWidth),32);
    assert.equal(await page.locator("#class-poster-title").textContent(),"Fixture approved poster");
    if(width===320){
      const beforeMedia=mediaCalls;posterDelay=1200;
      try{
        const nextResponse=page.waitForResponse(response=>response.url().endsWith("/api/class-tv/media")&&response.status()===200,{timeout:22000});
        await new Promise((resolve,reject)=>{const deadline=Date.now()+18000;const timer=setInterval(()=>{if(mediaCalls>beforeMedia){clearInterval(timer);resolve();}else if(Date.now()>deadline){clearInterval(timer);reject(Error("No poster reauthorization"));}},50);});
        assert.equal(await page.locator("#class-poster").isVisible(),true);
        await nextResponse;
      }finally{posterDelay=0;}
      posterDenied=true;
      try{
        await page.locator("#class-poster").waitFor({state:"hidden",timeout:20000});
        assert.equal(await page.locator("#class-poster-image").getAttribute("src"),null);
        assert.equal(await board.isVisible(),true);
      }finally{posterDenied=false;}
      await page.locator("#class-poster").waitFor({state:"visible",timeout:20000});
    }
    await fits();
    assert.equal(await page.locator("#classroom-school-name").textContent(),"Fixture school");
    assert.equal(await page.locator("#platform-emblem").isHidden(),true);
    await page.locator('[data-schedule="now"]').getByText("Fixture programming",{exact:false}).waitFor();
    await page.locator('[data-schedule="next"]').getByText("Fixture illustration",{exact:false}).waitFor();
    await page.getByText(literalNotice,{exact:true}).waitFor();
    assert.equal(await board.locator("#items strong, #announcement-text em").count(),0,"Classroom notices render as literal text");
    await page.locator("#announcement-text").waitFor();
    assert.equal(await page.locator("#announcement-text").textContent(),"First announcement — <em>First notice</em>  •  Second announcement — Second notice");
    await page.locator("#school-feature-text").getByText("School event fixture — Public event",{exact:true}).waitFor();
    assert.equal(await page.locator("#announcement-copy").getAttribute("aria-hidden"),"true");
    assert.equal(await page.locator("#announcement-track").evaluate(el=>el.getAnimations().length),1);
    const firstPosition=await page.locator("#announcement-track").evaluate(el=>el.getAnimations()[0].currentTime);
    await page.waitForFunction(first=>document.getElementById("announcement-track").getAnimations()[0]?.currentTime>first+80,firstPosition);
    await page.getByText("Officer submission", {exact:false}).waitFor();
    assert.equal(await page.locator("#count-present").textContent(),"2");
    const size=page.getByRole("button",{name:"Large text",exact:true});
    const originalSize=await page.locator("#schedule li").first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
    await size.click();
    assert.equal(await size.getAttribute("aria-pressed"),"true");
    assert.equal(await board.getAttribute("data-reading"),"large");
    assert.ok(await page.locator("#schedule li").first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize))>originalSize);
    await fits();
    if(width>=1060)assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),"Large text must retain landscape fit");
    await size.click();
    assert.equal(await size.getAttribute("aria-pressed"),"false");
    const effects=page.getByRole("button",{name:"Theme effects",exact:true});
    const layout=page.getByRole("button",{name:"Timetable focus",exact:true});
    assert.equal(await effects.getAttribute("aria-pressed"),"false");
    assert.equal(await page.locator("body").getAttribute("data-classroom-theme"),"forest");
    await effects.click();
    assert.equal(await board.getAttribute("data-effects"),"on");
    assert.match(await page.locator(".feature-panel").evaluate(el=>getComputedStyle(el,"::after").backgroundImage),/data:image/);
    await layout.click();
    assert.equal(await board.getAttribute("data-layout"),"timetable");
    for(const selector of [".schedule-panel",".feature-panel",".deadline-panel",".attendance-panel"])assert.ok(await page.locator(selector).isVisible());
    await fits();
    if(width>=1060){
      assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),"Focused layout must fit landscape");
      const bounds=await page.locator(".schedule-panel").boundingBox();
      await page.mouse.move(bounds.x+20,bounds.y+20);
      await page.waitForFunction(()=>document.querySelectorAll(".tv-pointer-trail").length>0);
      assert.ok(await page.locator(".tv-pointer-trail").count()<=6);
    }
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.waitForFunction(()=>document.getElementById("display-effects").disabled);
    assert.equal(await board.getAttribute("data-effects"),null);
    assert.equal(await page.locator(".tv-pointer-trail").count(),0);
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.waitForFunction(()=>!document.getElementById("display-effects").disabled);
    await layout.click();
    assert.equal(await board.getAttribute("data-layout"),null);
    const bulletin=page.getByRole("button",{name:"Bulletin focus",exact:true});
    await bulletin.click();
    assert.equal(await board.getAttribute("data-layout"),"bulletin");
    assert.equal(await layout.getAttribute("aria-pressed"),"false");
    for(const selector of [".schedule-panel",".feature-panel",".deadline-panel",".attendance-panel"])assert.ok(await page.locator(selector).isVisible());
    await fits();
    if(width>=1060)assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),"Bulletin layout must fit landscape");
    await bulletin.click();
    assert.equal(await board.getAttribute("data-layout"),null);
    await page.getByRole("button",{name:"School events",exact:true}).click();
    await page.getByRole("dialog").getByRole("heading",{name:"School events & announcements"}).waitFor();
    assert.match(await page.locator("#action-text").textContent(),/School event fixture[\s\S]+Public event/);
    await page.getByRole("button",{name:"Close classroom action"}).click();
    await page.getByRole("button",{name:"Opening prayer"}).click();
    await page.getByRole("dialog").getByRole("heading",{name:"Fixture opening prayer"}).waitFor();
    await page.getByRole("button",{name:"Close classroom action"}).click();
    await page.getByRole("button",{name:"Recitation picker"}).click();
    assert.match(await page.locator("#action-text").textContent(),/^Number [1-3]/);
    const picked=await page.locator("#action-text").textContent();
    await page.getByRole("button",{name:"Pick again"}).click();
    assert.notEqual(await page.locator("#action-text").textContent(),picked);
    await page.getByRole("button",{name:"Close classroom action"}).click();
    assert.equal(await page.getByRole("link",{name:"Open browser"}).getAttribute("href"),"https://www.google.com/");
    const pause = page.locator("#announcement-pause");
    await pause.click();
    assert.equal(await pause.getAttribute("aria-pressed"),"true");
    await pause.click();
    assert.equal(await pause.getAttribute("aria-pressed"),"false");
    await fits();
    if(width>=1060){
      assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),"Classroom canvas must fit landscape height");
      assert.ok(await page.locator("#announcement-strip").evaluate(el=>el.getBoundingClientRect().height<=56.5),"Ticker must remain single-line");
    }
    assert.equal(await page.locator("#announcement-track").evaluate(el=>el.getAnimations()[0].playState),"running");

    const lease = (await context.cookies(origin)).find(cookie => cookie.name === cookieName);
    assert.ok(lease?.httpOnly && lease.secure && lease.sameSite === "Strict");
    assert.ok(!lease.value.includes(token));
    assert.ok(lease.expires > Date.now()/1000 + 29*86400, "Renewed device cookie persists for long shutdowns");
    assert.deepEqual(await page.evaluate(() => [document.cookie,localStorage.length,sessionStorage.length]),["",0,0]);
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration("/").then(r => r?.active?.state === "activated"));
    assert.deepEqual(await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname)))).flat()),["/tv-offline.html"]);

    await page.reload();
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    assert.match(await page.locator("#connection-detail").textContent(),/Last verified feed: \d+s ago/);
    if(width===320){
      closedDay=true;
      await page.reload();
      await page.locator("#current-event").getByText("No instruction today",{exact:true}).waitFor();
      assert.equal(await page.locator("#schedule li").count(),0);
      assert.equal(await page.locator("#schedule-countdown").textContent(),"");
      closedDay=false;
      await page.reload();
      await page.locator('[data-schedule="now"]').getByText("Fixture programming",{exact:false}).waitFor();
    }
    const feedsBeforeOffline = feedCalls;
    await page.getByRole("button",{name:"Large text",exact:true}).click();
    await page.getByRole("button",{name:width===320?"School events":"Opening prayer",exact:true}).click();
    await context.setOffline(true);
    await page.getByText("Offline. Display content is hidden.",{exact:true}).waitFor();
    assert.equal(await board.isHidden(),true);
    assert.equal(await page.locator("#class-action").isVisible(),false);
    assert.equal(await page.locator("#action-text").textContent(),"");
    assert.equal(await board.getAttribute("data-reading"),null,"Offline state resets the local reading preference");
    assert.equal(await page.locator("#attendance-counts").isHidden(),true);
    assert.equal(await board.getByText(literalNotice,{exact:true}).count(),0,"Offline notices must leave the DOM");
    assert.equal(await page.locator("#class-poster-image").getAttribute("src"),null);
    assert.equal(await board.locator(".schedule-marker").count(),0,"Offline schedule markers must leave the DOM");
    assert.equal(await page.locator("#announcement-text").textContent(),"");
    assert.equal(await page.locator("#announcement-copy").textContent(),"");
    assert.equal(await page.locator("#school-feature-text").textContent(),"");
    await context.setOffline(false);
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    assert.ok(feedCalls > feedsBeforeOffline,"Reconnection must request a fresh authorized feed");
    assert.equal(await page.locator("#pair").isHidden(),true,"A valid device should not need to pair again");
    shortFeed = true;
    await page.reload();
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    failNextFeed = true;
    await board.waitFor({state:"hidden",timeout:5000});
    assert.equal(await board.getByText(literalNotice,{exact:true}).count(),0,"Expired content is removed, not just hidden");
    assert.equal(await page.locator("#class-poster-image").getAttribute("src"),null);
    assert.equal(await board.locator(".schedule-marker").count(),0,"Expired markers are removed with their timetable");
    assert.equal(await page.locator("#announcement-text").textContent(),"");
    assert.equal(await page.locator("#announcement-copy").textContent(),"");
    assert.equal(await page.locator("#school-feature-text").textContent(),"");
    if(width===320){
      await page.getByText("Reconnecting. Display content is hidden.",{exact:true}).waitFor({timeout:12000});
      assert.match(await page.locator("#connection-detail").textContent(),/Retry in \d+s/);
      shortFeed = failNextFeed = false;
      await page.getByRole("heading",{name:"Fixture classroom"}).waitFor({timeout:15000});
      assert.equal(await page.locator("#pair").isHidden(),true);
      assert.doesNotMatch(await page.locator("#connection-detail").textContent(),/Retry in/);
    }
    shortFeed = failNextFeed = false;

    await page.reload();
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    active = false; // Test-only stand-in for an upstream adviser/admin revocation.
    await page.reload();
    await page.getByLabel("Display access code").waitFor();
    assert.equal(await board.isHidden(),true);
    assert.equal((await context.cookies(origin)).some(cookie => cookie.name === cookieName),false);

    await pressStart("k7m4-x9p2");
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    const before = releaseCalls;
    failRelease = true;
    await page.getByRole("button",{name:"Switch channel"}).click();
    await page.getByText("Screen cleared. Reconnect to the network",{exact:false}).waitFor();
    assert.equal(await board.isHidden(),true);
    assert.equal((await context.cookies(origin)).some(cookie => cookie.name === cookieName),true);
    const feedsBeforeReload = feedCalls;
    await page.reload();
    await page.getByRole("button",{name:"Retry disconnect"}).waitFor();
    assert.equal(await board.isHidden(),true);
    assert.equal(feedCalls,feedsBeforeReload,"A pending disconnect must not resume the classroom feed");
    assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)),[["adminerva-tv:disconnect-pending","1"]]);
    failRelease = false;
    await page.getByRole("button",{name:"Retry disconnect"}).click();
    await page.getByText("Disconnected from this channel.",{exact:true}).waitFor();
    assert.equal(releaseCalls,before+1);
    assert.equal(await page.evaluate(() => localStorage.length),0);
    assert.equal(await board.isHidden(),true);
    assert.equal((await context.cookies(origin)).some(cookie => cookie.name === cookieName),false);

    await pressStart("r8t3-w6n5");
    await page.getByRole("heading",{name:"Fixture lobby"}).waitFor();
    assert.equal(await page.locator("#class-poster-image").getAttribute("src"),null);
    assert.equal(await page.locator("#classroom-school-logo").isHidden(),true);
    assert.equal(await page.locator("#classroom-school-name").isHidden(),true);
    assert.equal(await page.locator("#classroom-school-logo").getAttribute("src"),null);
    await page.getByText("Fixture institution",{exact:true}).waitFor();
    await page.locator("#lobby-items").getByText("Visitor notice",{exact:true}).waitFor();
    await page.locator("#lobby-headlines").waitFor({state:"visible"});
    assert.equal(await page.locator("#lobby-headline").textContent(),"Visitor notice");
    await page.getByText("Welcome to our school.",{exact:true}).waitFor();
    await page.locator("#lobby-service-status").getByText("Reported open",{exact:true}).waitFor();
    assert.match(await page.locator("#lobby-items").textContent(),/Event ·/);
    assert.equal(await page.locator("#lobby-service-hours").textContent(),"Hours: Weekdays, 8 AM–4 PM");
    await page.locator("#lobby-school-short-name").waitFor({state:"visible"});
    await page.waitForFunction(()=>document.querySelector("#lobby-school-logo").naturalWidth===32);
    assert.equal(await page.locator("#lobby-school-short-name").textContent(),"FI");
    assert.equal(await board.isHidden(),true);
    assert.equal(await page.locator("#class-actions").isHidden(),true);
    assert.equal(await page.locator("#lobby-board").isVisible(),true);
    await fits();
    await page.reload();
    await page.getByText("Fixture institution",{exact:true}).waitFor();
    await context.setOffline(true);
    await page.getByText("Offline. Display content is hidden.",{exact:true}).waitFor();
    assert.equal(await page.locator("#lobby-board").isHidden(),true);
    assert.equal(await page.locator("#lobby-school-name").textContent(),"");
    assert.equal(await page.locator("#lobby-school-short-name").textContent(),"");
    assert.equal(await page.locator("#lobby-items").textContent(),"");
    assert.equal(await page.locator("#lobby-headline").textContent(),"");
    assert.equal(await page.locator("#lobby-headlines").isHidden(),true);
    assert.equal(await page.locator("#lobby-school-logo").getAttribute("src"),null);
    assert.equal(await page.locator("#lobby-service-status").textContent(),"");
    assert.equal(await page.locator("#lobby-service").isHidden(),true);
    await context.setOffline(false);
    await page.getByText("Fixture institution",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Switch channel"}).click();
    await page.getByText("Disconnected from this channel.",{exact:true}).waitFor();
    assert.equal(await page.locator("#lobby-board").isHidden(),true);
    assert.equal(await page.locator("#lobby-school-name").textContent(),"");
    assert.equal(await page.locator("#lobby-items").textContent(),"");
    assert.equal(await page.locator("#lobby-headline").textContent(),"");
    assert.equal(await page.locator("#lobby-headlines").isHidden(),true);
    await pressStart("k7m4-x9p2");
    await page.getByRole("heading",{name:"Fixture classroom"}).waitFor();
    assert.equal(await page.locator("#lobby-board").isHidden(),true);
    assert.equal(await page.locator("#class-actions").isVisible(),true);
    await page.getByRole("button",{name:"Switch channel"}).click();
    await page.getByText("Disconnected from this channel.",{exact:true}).waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    originOffline = true;
    try {
      await page.goto(origin + "/");
      await page.getByRole("heading",{name:"Adminerva TV is offline"}).waitFor();
    } finally { originOffline = false; }
    assert.equal(await page.getByText(literalNotice).count(),0);
    if(width===320){
      await page.getByLabel("Display access code").waitFor({timeout:45000});
      assert.equal(await board.isHidden(),true,"Offline launch must recover without reviving old content");
    }
    await context.close();
    console.log("Adminerva TV fixture passed:",width,height);
  }

  // An initial 503 must not require a page reload or expose the pairing UI
  // before the dedicated origin is verified.
  const recovering = await browser.newPage();
  let startupUnavailable = true, startupChecks = 0, startupApiCalls = 0;
  await recovering.route(origin + "/**", async route => {
    const request = route.request();
    if (new URL(request.url()).pathname.startsWith("/api/class-tv/")) startupApiCalls++;
    if (request.url() === origin + "/" && request.method() === "HEAD") {
      startupChecks++;
      if (startupUnavailable) return route.fulfill({status:503,body:"Unavailable"});
    }
    return route.continue();
  });
  await recovering.goto(origin + "/");
  await recovering.getByText("Display site unavailable. Retrying secure connection…",{exact:true}).waitFor();
  assert.equal(await recovering.locator("#pair").isHidden(),true);
  assert.equal(await recovering.locator("#board").isHidden(),true);
  assert.equal(startupApiCalls,0);
  assert.equal(await recovering.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),0);
  startupUnavailable = false;
  await recovering.getByLabel("Display access code").waitFor({timeout:20000});
  assert.ok(startupChecks >= 2,"Retry must obtain fresh origin proof");
  assert.equal(startupApiCalls,1,"Resume only once after origin proof");
  await recovering.close();

  dedicated = false;
  const ordinary = await browser.newPage();
  await ordinary.goto(origin + "/");
  await ordinary.getByText("Open Adminerva TV on the school’s dedicated secure display site.").waitFor();
  assert.equal(await ordinary.locator("#pair").isHidden(),true);
  assert.equal(await ordinary.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),0);
  await ordinary.close();
  console.log("Adminerva TV rejects a browser origin without the gateway proof");
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(done => server.close(done));
  await rm(tmp,{recursive:true,force:true});
}
