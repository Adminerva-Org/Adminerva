// Browser check for real notice-management UI with a local fake callable.
// This exercises browser controls and exact payloads, not backend authorization.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright";

const source = await readFile(new URL("../js/class-tv/notice-manager.mjs", import.meta.url));
const advisorySource = await readFile(new URL("../js/teacher/advisory-class-tv.mjs", import.meta.url));
const scopeSource = await readFile(new URL("../js/class-tv/scope.mjs", import.meta.url));
const advisoryFixture = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Class TV advisory fixture</title><p id="availability" role="status"></p><section id="host" hidden><button id="launch">Manage Class TV</button></section><dialog id="dialog"><p id="status"></p><output id="pin" tabindex="-1" hidden></output><div id="body"></div><div id="notice"></div><button id="close">Close fixture</button></dialog><script type="module" src="/advisory-fixture.mjs"></script></html>';
const advisoryHarness = [
  'import {createAdvisoryClassTv} from "/teacher/advisory-class-tv.mjs";',
  'const scope = {schoolId:"fixture-school",sectionId:"fixture-section",yearId:"fixture-year"};',
  'const el = id => document.getElementById(id);',
  'let allowed = true, enabled = false, revision = 0, code="K7M4X9P2";',
  'const panel = createAdvisoryClassTv({host:el("host"),launch:el("launch"),dialog:el("dialog"),status:el("status"),body:el("body"),pinOutput:el("pin"),noticeHost:el("notice"),availability:el("availability"),call:async (_scope,action) => { if (action === "access" && !allowed) throw Error("Unavailable"); if(action==="display_rotate_code"){enabled=true;revision++;return {code};} return ({',
  ' access:{...scope,permissions:{adviser:true}},display_settings:{revision,enabled,configuredByCurrentAdviser:enabled,canRotate:true,canDisable:enabled,hasAccessCode:enabled},display_device_list:{devices:[]},officer_list:{candidates:[],appointments:[]},content_list:{items:[]},display_access_code:{code}',
  '})[action]; }});',
  'window.fixtureLegacyCode = () => {code="001234567890";};',
  'window.fixtureAdvisoryAccess = value => { allowed=value; panel.setScope(scope); };',
  'panel.setScope(scope); el("close").onclick = () => el("dialog").close();'
].join("\n");
const fixture = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Class TV management fixture</title><main></main><script type="module" src="/fixture.mjs"></script></html>';
const harness = [
  'import {createClassTvNoticeManager} from "/notice-manager.mjs";',
  'const scope = {schoolId:"fixture-school",sectionId:"fixture-section",yearId:"fixture-year"};',
  'const audit = []; window.fixtureCalls = audit; let record;',
  'window.updateFixtureDraft = title => {record = {...record,title,revision:record.revision+1};};',
  'for (const role of ["officer","adviser","school_admin"]) {',
  ' const host = document.createElement("section"); host.id = role; document.querySelector("main").append(host);',
  ' const manager = createClassTvNoticeManager({host,call:async (received,action,data) => {',
  '   audit.push({role,received,action,data});',
  '   if (action === "content_list") return {schoolTimeZone:window.fixtureSchoolTimeZone,items:record && record.status !== "withdrawn" &&',
  '    (role !== "school_admin" || record.status === "published") ? [record] : []};',
  '   if ((action === "content_publish" || action === "content_withdraw" || (action === "content_draft" && data.expectedRevision)) && data.expectedRevision !== record?.revision) {',
  '     throw Object.assign(Error("Changed"),{code:"functions/failed-precondition"});',
  '   }',
  '   if (action === "content_draft") {',
  '     record = {...data, revision:data.expectedRevision+1, status:"draft", canEdit:true, canPublish:true};',
  '   } else if (action === "content_publish") {',
  '     record = {...record, revision:data.expectedRevision+1, status:"published", live:data.visibleFrom===undefined, canWithdraw:true,visibleFrom:data.visibleFrom,visibleUntil:data.visibleUntil};',
  '   } else if (action === "content_withdraw") { record = {...record, revision:3, status:"withdrawn"}; }',
  '   else throw Error("unexpected action");',
  '   return record;',
  ' }});',
  ' manager.setScope(scope, role);',
  '}'
].join("\n");

const channelSource=await readFile(new URL("../js/class-tv/display-channel-manager.mjs",import.meta.url));
const adminHtml=await readFile(new URL("../school-admin.html",import.meta.url),"utf8");
const channelMarkup=adminHtml.slice(adminHtml.indexOf('<section id="displays-kiosks"'),adminHtml.indexOf('<section id="adminClassTv"'));
assert.ok(channelMarkup.includes('id="displayChannelsDialog"'));
const channelFixture='<!doctype html><html lang="en"><meta charset="utf-8"><title>Display directory fixture</title>'+channelMarkup+'<script type="module" src="/channel-fixture.mjs"></script></html>';
const channelHarness=`
import {createDisplayChannelManager} from "/display-channel-manager.mjs";
const el=id=>document.getElementById(id); let rows=[],serial=0,activationAvailable=false,departmentActivationAvailable=false,queues=new Map(),devices=[{deviceId:"a".repeat(22),pairedAtMs:Date.now()-10000,expiresAtMs:Date.now()+100000}];window.fixtureChannelCalls=[];window.fixtureEnableLobby=()=>{activationAvailable=true;};window.fixtureEnableDepartments=()=>{departmentActivationAvailable=true;};
const types=[{channelType:"classroom",label:"Classroom",modes:["operational_tv"],draftOnly:false},{channelType:"finance",label:"Finance",modes:["information_tv","interactive_kiosk"],draftOnly:true},{channelType:"faculty",label:"Faculty Room",modes:["information_tv"],draftOnly:true},{channelType:"lobby",label:"School Lobby",modes:["information_tv","interactive_kiosk"],draftOnly:true}];
const manager=createDisplayChannelManager({
 host:el("displays-kiosks"),launch:el("displayChannelsOpen"),dialog:el("displayChannelsDialog"),status:el("displayChannelsStatus"),
 list:el("displayChannelsList"),form:el("displayChannelsForm"),name:el("displayChannelName"),location:el("displayChannelLocation"),
 type:el("displayChannelType"),mode:el("displayChannelMode"),save:el("displayChannelSave"),cancel:el("displayChannelCancel"),
 reload:el("displayChannelsReload"),close:el("displayChannelsClose"),call:async(schoolId,action,data)=>{
 window.fixtureChannelCalls.push({schoolId,action,data});
 if(action==="display_channel_catalog")return {schoolId,types,activationAvailable,departmentActivationAvailable,queueAvailable:departmentActivationAvailable,channels:rows.filter(row=>row.schoolId===schoolId&&row.status!=="archived")};
 let row=rows.find(item=>item.schoolId===schoolId&&item.channelId===data.channelId);
 if(action.startsWith("display_queue_")){
   if(!row||!row.enabled)throw Error("Inactive channel");
   let q=queues.get(row.channelId)||{revision:0,state:"not_started",current:null,waiting:[],lastTicket:0,expiresAtMs:null};
   let issued=null;
   if(action!=="display_queue_get"){
     if(q.revision!==data.expectedRevision)throw Error("Conflict");
     q={...q,revision:q.revision+1,waiting:[...q.waiting]};
     if(action==="display_queue_open")Object.assign(q,{state:"open",current:null,waiting:[],lastTicket:0,expiresAtMs:data.expiresAtMs});
     if(action==="display_queue_issue"){issued=++q.lastTicket;q.waiting.push(issued);}
     if(action==="display_queue_next")q.current=q.waiting.shift();
     if(action==="display_queue_finish")q.current=null;
     if(action==="display_queue_close")Object.assign(q,{state:"closed",current:null,waiting:[]});
     queues.set(row.channelId,q);
   }
   return {schoolId,channelId:row.channelId,queue:q,issued,serverNow:Date.now()};
 }
 if(action==="create_display_channel_draft"){row={...data,schoolId,channelId:String(++serial).padStart(32,"0"),revision:1,status:"draft",enabled:false,locator:"FINANCE-FIXTURE"};rows.push(row);}
 else{
   if(!row||row.revision!==data.expectedRevision)throw Object.assign(Error("Conflict"),{code:"functions/failed-precondition"});
   if(action==="display_channel_devices"||action==="revoke_display_channel_device"){
     if(action==="revoke_display_channel_device")devices=devices.filter(device=>device.deviceId!==data.deviceId);
     return {schoolId,channel:row,maxDevices:3,devices};
   }
   if(action==="reveal_display_channel_code")return {schoolId,channel:row,code:"K7M4X9P2"};
   if(action==="update_display_channel_service_info"){Object.assign(row,{serviceInfo:data.serviceInfo,revision:row.revision+1});return {schoolId,channel:row};}
    if(action==="update_display_channel_presentation"){Object.assign(row,{presentation:data.presentation,revision:row.revision+1});return {schoolId,channel:row};}
   const nextStatus=action==="archive_display_channel_draft"?"archived":action==="activate_display_channel"||action==="rotate_display_channel_code"?"active":action==="disable_display_channel"?"disabled":"draft";
   Object.assign(row,data,{revision:row.revision+1,status:nextStatus,enabled:nextStatus==="active"});
 }
 return {schoolId,channel:row};
 }});
window.fixtureChannelSchool=school=>manager.setScope(school);manager.setScope("fixture-school");
`;
const schoolAnnouncementsHtml=await readFile(new URL("../school-announcements.html",import.meta.url),"utf8");
const operatorMarkup=schoolAnnouncementsHtml.slice(schoolAnnouncementsHtml.indexOf('<section id="sa-display-operations"'),schoolAnnouncementsHtml.indexOf('<section id="sa-workspace"'));
assert.ok(operatorMarkup.includes('id="sa-display-dialog"'));
const operatorFixture='<!doctype html><html lang="en"><meta charset="utf-8"><title>Delegated display operations</title>'+operatorMarkup+'<script type="module" src="/operator-fixture.mjs"></script></html>';
const operatorHarness=`
import {createDisplayChannelManager} from "/display-channel-manager.mjs";
const el=id=>document.getElementById("sa-display-"+id);
let permitted=true;window.fixtureRevoke=()=>{permitted=false;};
let row={channelId:"a".repeat(32),channelType:"finance",displayMode:"information_tv",revision:2,enabled:true,status:"active",name:"Finance counter",locator:"FINANCE-A",location:"Office"};
window.fixtureOperatorCalls=[];
const manager=createDisplayChannelManager({host:el("operations"),launch:el("open"),dialog:el("dialog"),status:el("status"),list:el("list"),reload:el("reload"),close:el("close"),operatorOnly:true,call:async(schoolId,action,data)=>{
  window.fixtureOperatorCalls.push({schoolId,action,data});
  if(!permitted)throw Object.assign(Error("Revoked"),{code:"functions/permission-denied"});
  if(action==="display_channel_catalog")return {schoolId,access:"department_operator",types:[{channelType:"finance",label:"Finance",modes:["information_tv"]}],channels:[row],activationAvailable:false,departmentActivationAvailable:false,departmentOperationsAvailable:true,queueAvailable:true};
  if(action==="update_display_channel_service_info"){row={...row,serviceInfo:data.serviceInfo,revision:row.revision+1};return {schoolId,channel:row};}
  if(action==="display_queue_get")return {schoolId,channelId:row.channelId,queue:{revision:0,state:"not_started",current:null,waiting:[],lastTicket:0,expiresAtMs:null},serverNow:Date.now()};
  throw Error("Unexpected delegated action");
}});manager.setScope("fixture-school");window.fixtureOperatorSchool=school=>manager.setScope(school);
`;
const assets = new Map([
  ["/operator",["text/html; charset=utf-8",operatorFixture]],
  ["/operator-fixture.mjs",["text/javascript; charset=utf-8",operatorHarness]],
  ["/channels",["text/html; charset=utf-8",channelFixture]],
  ["/channel-fixture.mjs",["text/javascript; charset=utf-8",channelHarness]],
  ["/display-channel-manager.mjs",["text/javascript; charset=utf-8",channelSource]],
  ["/", ["text/html; charset=utf-8",fixture]],
  ["/advisory", ["text/html; charset=utf-8",advisoryFixture]],
  ["/advisory-fixture.mjs", ["text/javascript; charset=utf-8",advisoryHarness]],
  ["/teacher/advisory-class-tv.mjs", ["text/javascript; charset=utf-8",advisorySource]],
  ["/class-tv/scope.mjs", ["text/javascript; charset=utf-8",scopeSource]],
  ["/class-tv/notice-manager.mjs", ["text/javascript; charset=utf-8",source]],
  ["/notice-manager.mjs", ["text/javascript; charset=utf-8",source]],
  ["/fixture.mjs", ["text/javascript; charset=utf-8",harness]]
]);
const server = createServer((req,res) => {
  const response = assets.get(new URL(req.url,"http://localhost").pathname);
  if (!response) { res.writeHead(404); return res.end(); }
  res.writeHead(200,{"Content-Type":response[0]});
  res.end(response[1]);
});

let browser;
try {
  await new Promise((done,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",done);
  });
  browser = await chromium.launch({headless:true,args:["--disable-dev-shm-usage"]});
  const page = await browser.newPage({viewport:{width:320,height:740}});
  page.setDefaultTimeout(10_000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  const officer = page.locator("#officer"), adviser = page.locator("#adviser"), admin = page.locator("#school_admin");

  await officer.getByRole("button",{name:"New draft"}).click();
  await officer.getByLabel("Notice type").selectOption("reminder");
  await officer.getByLabel("Title",{exact:true}).fill("Bring supplies");
  await officer.getByLabel("Message (optional)").fill("Bring paper\nand a pen.");
  await officer.getByRole("button",{name:"Save draft"}).click();
  await officer.getByText("Draft saved. It is not on the TV.").waitFor();
  assert.equal(await officer.getByRole("button",{name:"Review for TV"}).count(),0);
  assert.equal(await officer.getByRole("button",{name:"Withdraw notice"}).count(),0);
  assert.equal(await admin.getByRole("button",{name:"New draft"}).count(),0);
  await admin.getByRole("button",{name:"Refresh notices"}).click();
  await admin.getByText("No notices to show.").waitFor();

  await adviser.getByRole("button",{name:"Refresh notices"}).click();
  await adviser.getByRole("button",{name:"Review for TV"}).click();
  await adviser.getByText("Review before publishing").waitFor();
  assert.equal(await adviser.locator("form").getByText("Bring paper and a pen.").count(),1);
  await adviser.getByRole("button",{name:"Publish to classroom TV"}).click();
  assert.equal(await page.evaluate(() => window.fixtureCalls.filter(x => x.action === "content_publish").length),0);
  await adviser.getByLabel("Show immediately for").selectOption("day");
  await adviser.getByRole("checkbox",{name:/I reviewed this exact notice/}).check();
  await adviser.getByRole("button",{name:"Publish to classroom TV"}).click();
  await adviser.getByText("Notice approved for the classroom display.").waitFor();
  await admin.getByRole("button",{name:"Refresh notices"}).click();
  await admin.getByText("On TV now",{exact:false}).waitFor();
  assert.equal(await admin.getByRole("button",{name:/New draft|Edit draft|Review for TV|Withdraw notice/}).count(),0);

  page.once("dialog", dialog => dialog.accept());
  await adviser.getByRole("button",{name:"Withdraw notice"}).click();
  await adviser.getByText("Notice withdrawn.",{exact:true}).waitFor();
  await admin.getByRole("button",{name:"Refresh notices"}).click();
  await admin.getByText("No notices to show.").waitFor();
  const [draft,publish,withdraw] = await page.evaluate(() => window.fixtureCalls.filter(x => x.action !== "content_list"));
  const expectedScope = {schoolId:"fixture-school",sectionId:"fixture-section",yearId:"fixture-year"};
  assert.match(draft.data.itemId,/^[a-f0-9-]{36}$/);
  assert.deepEqual(draft,{role:"officer",received:expectedScope,action:"content_draft",data:{
    itemId:draft.data.itemId, expectedRevision:0,kind:"reminder",title:"Bring supplies",body:"Bring paper and a pen."}});
  assert.deepEqual(publish,{role:"adviser",received:expectedScope,action:"content_publish",data:{
    itemId:draft.data.itemId,expectedRevision:1,screenSafe:true,durationMs:86_400_000}});
  assert.deepEqual(withdraw,{role:"adviser",received:expectedScope,action:"content_withdraw",data:{
    itemId:draft.data.itemId,expectedRevision:2}});
  await page.reload();
  await officer.getByRole("button",{name:"New draft"}).click();
  await officer.getByLabel("Title",{exact:true}).fill("Original draft");
  await officer.getByRole("button",{name:"Save draft"}).click();
  await officer.getByRole("button",{name:"Edit draft"}).click();
  await officer.getByLabel("Title",{exact:true}).fill("Unsaved officer text");
  await page.evaluate(() => window.updateFixtureDraft("Saved on another device"));
  await officer.getByRole("button",{name:"Save draft"}).click();
  await officer.getByText("This draft changed while you were editing. Nothing was overwritten.").waitFor();
  assert.equal(await officer.getByLabel("Title",{exact:true}).inputValue(),"Unsaved officer text");
  assert.equal(await officer.getByRole("button",{name:"Save draft"}).count(),0);
  await officer.getByText("Saved on another device",{exact:true}).waitFor();

  await adviser.getByRole("button",{name:"Refresh notices"}).click();
  await adviser.getByRole("button",{name:"Review for TV"}).click();
  await adviser.getByRole("checkbox",{name:/I reviewed this exact notice/}).check();
  await page.evaluate(() => window.updateFixtureDraft("Current reviewed title"));
  await adviser.getByRole("button",{name:"Publish to classroom TV"}).click();
  await adviser.getByText("This notice changed before publication.",{exact:false}).waitFor();
  assert.equal(await adviser.getByRole("button",{name:"Publish to classroom TV"}).count(),0);
  await page.evaluate(()=>{window.fixtureSchoolTimeZone="Asia/Manila";});
  await adviser.getByRole("button",{name:"Refresh notices"}).click();
  await adviser.getByRole("button",{name:"Review for TV"}).click();
  await adviser.locator("form").getByText("Current reviewed title",{exact:true}).waitFor();
  assert.equal(await adviser.getByRole("checkbox",{name:/I reviewed this exact notice/}).evaluate(x=>x.checked),false);
  await adviser.getByLabel("Publication timing").selectOption("scheduled");
  const windowStart=new Date(Date.now()+9*3600000).toISOString().slice(0,16),windowEnd=new Date(Date.now()+10*3600000).toISOString().slice(0,16);
  await adviser.getByLabel("Start (Asia/Manila)").fill(windowStart);
  await adviser.getByLabel("End (Asia/Manila)").fill(windowEnd);
  await adviser.getByRole("checkbox",{name:/I reviewed this exact notice/}).check();
  await adviser.getByRole("button",{name:"Publish to classroom TV"}).click();
  await adviser.getByText("Notice scheduled for the classroom display.").waitFor();
  await adviser.getByText("Scheduled / not currently on TV",{exact:false}).waitFor();
  const scheduledCall=await page.evaluate(()=>window.fixtureCalls.filter(x=>x.action==="content_publish").at(-1));
  assert.equal(scheduledCall.data.visibleFrom,Date.parse(windowStart+":00+08:00"));
  assert.equal(scheduledCall.data.visibleUntil,Date.parse(windowEnd+":00+08:00"));
  assert.equal(scheduledCall.data.durationMs,undefined);
  assert.equal(scheduledCall.data.expectedSchoolTimeZone,"Asia/Manila");
  await page.addInitScript(() => {
    window.fixtureClipboard = [];
    window.fixtureDenyClipboard = false;
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async value => {
      if (window.fixtureDenyClipboard) throw Error("Fixture permission denied");
      window.fixtureClipboard.push(value);
    }}});
  });
  await page.goto("http://127.0.0.1:" + server.address().port + "/advisory");
  await page.locator("#host").waitFor({state:"visible"});
  assert.equal(await page.locator("#availability").isHidden(),true);
  await page.evaluate(() => window.fixtureAdvisoryAccess(false));
  await page.getByText("Class TV is currently unavailable for this advisory.",{exact:false}).waitFor();
  assert.equal(await page.locator("#host").isHidden(),true);
  await page.evaluate(() => window.fixtureAdvisoryAccess(true));
  await page.getByRole("button",{name:"Manage Class TV"}).click();
  await page.getByRole("button",{name:"Enable classroom TV"}).click();
  await page.getByText("K7M4-X9P2",{exact:true}).waitFor();
  const preview=page.getByRole("region",{name:"Sample display layout preview"});
  await preview.waitFor({state:"visible"});
  await page.getByLabel("Default layout").selectOption("bulletin");
  await page.getByLabel("Attendance panel and recitation picker").selectOption("hide");
  assert.equal(await preview.getByText("Attendance",{exact:true}).count(),0);
  await preview.getByText("Attendance and picker hidden.",{exact:false}).waitFor();
  await page.getByLabel("Attendance panel and recitation picker").selectOption("show");
  await preview.getByText("Attendance",{exact:true}).waitFor();
  assert.equal(await page.getByLabel("Class locator").count(),0);
  await page.getByRole("button",{name:"Copy access code"}).click();
  await page.getByText("Access code copied.",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixtureClipboard),["K7M4X9P2"]);
  await page.getByRole("button",{name:"Show / hide access code"}).click();
  assert.equal(await page.locator("#pin").isHidden(),true);
  await page.getByRole("button",{name:"Close fixture"}).click();
  await page.waitForFunction(() => document.querySelector("#pin").textContent === "");
  await page.evaluate(() => window.fixtureLegacyCode());
  await page.getByRole("button",{name:"Manage Class TV"}).click();
  await page.getByRole("button",{name:"Show / hide access code"}).click();
  await page.getByText("0012-3456-7890",{exact:true}).waitFor();
  await page.evaluate(() => {window.fixtureDenyClipboard=true;});
  await page.getByRole("button",{name:"Copy access code"}).click();
  await page.getByText("Access code shown. Copy the code manually.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Close fixture"}).click();
  await page.waitForFunction(() => document.querySelector("#pin").textContent === "");
  await page.goto("http://127.0.0.1:"+server.address().port+"/channels");
  await page.getByRole("button",{name:"Manage display channels"}).click();
  await page.getByText("No departmental channel drafts yet.").waitFor();
  await page.getByLabel("Channel name").fill("Cashier kiosk");
  await page.getByLabel("Channel type").selectOption("finance");
  await page.getByLabel("Operating mode").selectOption("interactive_kiosk");
  await page.getByLabel("Location (optional)").fill("Finance Office");
  await page.getByRole("button",{name:"Create draft"}).click();
  await page.getByRole("heading",{name:"Cashier kiosk"}).waitFor();
  await page.getByText("Draft — inactive; no access code").waitFor();
  await page.getByRole("button",{name:"Edit draft"}).click();
  await page.getByLabel("Channel name").fill("Cashier service");
  await page.getByRole("button",{name:"Save draft changes"}).click();
  await page.getByRole("heading",{name:"Cashier service"}).waitFor();
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Archive draft"}).click();
  await page.getByText("No departmental channel drafts yet.").waitFor();
  await page.evaluate(()=>window.fixtureChannelSchool("other-school"));
  assert.equal(await page.locator("#displayChannelsDialog").isVisible(),false);
  const writes=await page.evaluate(()=>window.fixtureChannelCalls.filter(row=>row.action!=="display_channel_catalog"));
  assert.deepEqual(writes.map(row=>row.action),["create_display_channel_draft","update_display_channel_draft","archive_display_channel_draft"]);
  assert.ok(writes.every(row=>row.schoolId==="fixture-school"&&!Object.hasOwn(row.data,"enabled")&&!Object.hasOwn(row.data,"code")));
  await page.evaluate(()=>{window.fixtureEnableLobby();window.fixtureChannelSchool("fixture-school");});
  await page.getByRole("button",{name:"Manage display channels"}).click();
  await page.getByText("No departmental channel drafts yet.").waitFor();
  await page.getByLabel("Channel name").fill("Entrance display");
  await page.getByLabel("Channel type").selectOption("lobby");
  await page.getByLabel("Operating mode").selectOption("information_tv");
  await page.getByRole("button",{name:"Create draft"}).click();
  await page.getByRole("heading",{name:"Entrance display"}).waitFor();
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Activate lobby TV"}).click();
  await page.getByText("Active — access code assigned").waitFor();
  await page.getByRole("button",{name:"Display appearance",exact:true}).click();
  await page.getByLabel("Public welcome message").fill("Welcome visitors");
  await page.getByLabel("Color theme").selectOption("forest");
  await page.getByLabel("Announcement layout").selectOption("spotlight");
  await page.getByLabel("Seconds per notice page").fill("20");
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Save display appearance"}).click();
  await page.getByText("Display appearance saved. Existing access code and devices are unchanged.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Display appearance",exact:true}).click();
  assert.equal(await page.getByLabel("Public welcome message").inputValue(),"Welcome visitors");
  assert.equal(await page.getByLabel("Color theme").inputValue(),"forest");
  await page.getByRole("button",{name:"Display appearance",exact:true}).click();
  assert.equal(await page.getByText("K7M4-X9P2",{exact:true}).count(),0);
  await page.getByRole("button",{name:"Show / hide access code"}).click();
  await page.getByText("K7M4-X9P2",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Show / hide access code"}).click();
  assert.equal(await page.getByText("K7M4-X9P2",{exact:true}).count(),0);
  await page.getByRole("button",{name:"Show / hide access code"}).click();
  await page.getByText("K7M4-X9P2",{exact:true}).waitFor();
  await page.evaluate(()=>window.fixtureChannelSchool("other-school"));
  assert.equal(await page.locator("#displayChannelsDialog").isVisible(),false);
  assert.equal(await page.getByText("K7M4-X9P2",{exact:true}).count(),0);
  await page.evaluate(()=>window.fixtureChannelSchool("fixture-school"));
  await page.getByRole("button",{name:"Manage display channels"}).click();
  await page.getByRole("button",{name:"Authorized devices"}).click();
  await page.getByText("1 of 3 authorized devices",{exact:true}).waitFor();
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Revoke device"}).click();
  await page.getByText("0 of 3 authorized devices",{exact:true}).waitFor();
  await page.evaluate(()=>window.fixtureChannelSchool("other-school"));
  assert.equal(await page.locator("#displayChannelsDialog").isVisible(),false);
  await page.evaluate(()=>{window.fixtureEnableDepartments();window.fixtureChannelSchool("fixture-school");});
  await page.getByRole("button",{name:"Manage display channels"}).click();
  await page.getByLabel("Channel name").fill("Cashier information");
  await page.getByLabel("Channel type").selectOption("finance");
  await page.getByLabel("Operating mode").selectOption("information_tv");
  await page.getByRole("button",{name:"Create draft"}).click();
  const cashier=page.locator("article").filter({has:page.getByRole("heading",{name:"Cashier information"})});
  await cashier.getByRole("button",{name:"Activate information TV"}).waitFor();
  page.once("dialog",dialog=>dialog.accept());await cashier.getByRole("button",{name:"Activate information TV"}).click();
  await cashier.getByText("Active — access code assigned").waitFor();
  await cashier.getByRole("button",{name:"Display appearance",exact:true}).waitFor();
  await cashier.getByRole("button",{name:"Service information",exact:true}).click();
  await cashier.getByLabel("Published operating hours").fill("Weekdays, 8 AM–4 PM");
  await cashier.getByLabel("Public service instructions").fill("Ask at the counter.");
  page.once("dialog",dialog=>dialog.accept());await cashier.getByRole("button",{name:"Save service information",exact:true}).click();
  await page.getByText("Service information saved. Existing access code and devices are unchanged.",{exact:true}).waitFor();
  await cashier.getByRole("button",{name:"Service information",exact:true}).click();
  assert.equal(await cashier.getByLabel("Published operating hours").inputValue(),"Weekdays, 8 AM–4 PM");
  await cashier.getByRole("button",{name:"Anonymous queue",exact:true}).click();
  await cashier.getByRole("button",{name:"Open queue",exact:true}).waitFor();
  page.once("dialog",dialog=>dialog.accept());await cashier.getByRole("button",{name:"Open queue",exact:true}).click();
  await cashier.getByRole("button",{name:"Issue ticket",exact:true}).click();
  await cashier.getByText("Issued ticket: Q001",{exact:true}).waitFor();
  await cashier.getByRole("button",{name:"Call next",exact:true}).click();
  await cashier.getByText("Now serving: Q001 · 0 waiting",{exact:true}).waitFor();
  await cashier.getByRole("button",{name:"Finish current",exact:true}).click();
  await cashier.getByText("Now serving: — · 0 waiting",{exact:true}).waitFor();
  page.once("dialog",dialog=>dialog.accept());await cashier.getByRole("button",{name:"Close queue",exact:true}).click();
  await cashier.getByText("Queue not open.",{exact:true}).waitFor();
  await page.goto("http://127.0.0.1:"+server.address().port+"/operator");
  await page.getByRole("button",{name:"Manage assigned displays"}).click();
  await page.getByRole("heading",{name:"Finance counter"}).waitFor();
  assert.equal(await page.getByRole("button",{name:/Create draft|Activate|Edit draft|Archive draft|Rotate access code|Show \/ hide access code|Authorized devices|Disable information TV/}).count(),0);
  await page.getByRole("button",{name:"Service information",exact:true}).click();
  await page.getByLabel("Published operating hours").fill("Weekdays");
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Save service information"}).click();
  await page.getByText("Service information saved. Existing access code and devices are unchanged.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Anonymous queue",exact:true}).click();
  await page.getByRole("button",{name:"Open queue",exact:true}).waitFor();
  await page.evaluate(()=>window.fixtureRevoke());
  await page.getByRole("button",{name:"Refresh queue",exact:true}).click();
  await page.getByText("Display access changed. Refresh to verify your assignment.").waitFor();
  assert.equal(await page.getByRole("heading",{name:"Finance counter"}).count(),0);
  await page.evaluate(()=>window.fixtureOperatorSchool("other-school"));
  assert.equal(await page.locator("#sa-display-dialog").isVisible(),false);
  console.log("Class TV and gated information channel management fixture passed");
} finally {
  await browser?.close();
  if (server.listening) await new Promise(done => server.close(done));
}
