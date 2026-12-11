// Browser check for real notice-management UI with a local fake callable.
// This exercises browser controls and exact payloads, not backend authorization.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright";

const source = await readFile(new URL("../js/class-tv/notice-manager.mjs", import.meta.url));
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
  '   if (action === "content_list") return {items:record && record.status !== "withdrawn" &&',
  '    (role !== "school_admin" || record.status === "published") ? [record] : []};',
  '   if ((action === "content_publish" || action === "content_withdraw" || (action === "content_draft" && data.expectedRevision)) && data.expectedRevision !== record?.revision) {',
  '     throw Object.assign(Error("Changed"),{code:"functions/failed-precondition"});',
  '   }',
  '   if (action === "content_draft") {',
  '     record = {...data, revision:data.expectedRevision+1, status:"draft", canEdit:true, canPublish:true};',
  '   } else if (action === "content_publish") {',
  '     record = {...record, revision:data.expectedRevision+1, status:"published", live:true, canWithdraw:true};',
  '   } else if (action === "content_withdraw") { record = {...record, revision:3, status:"withdrawn"}; }',
  '   else throw Error("unexpected action");',
  '   return record;',
  ' }});',
  ' manager.setScope(scope, role);',
  '}'
].join("\n");

const assets = new Map([
  ["/", ["text/html; charset=utf-8",fixture]],
  ["/notice-manager.mjs", ["text/javascript; charset=utf-8",source]],
  ["/fixture.mjs", ["text/javascript; charset=utf-8",harness]]
]);
const server = createServer((req,res) => {
  const response = assets.get(req.url);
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
  await adviser.getByRole("button",{name:"Review for TV"}).click();
  await adviser.locator("form").getByText("Current reviewed title",{exact:true}).waitFor();
  assert.equal(await adviser.getByRole("checkbox",{name:/I reviewed this exact notice/}).evaluate(x=>x.checked),false);
  console.log("Class TV management browser fixture passed: role workflow and changed-draft recovery");
} finally {
  await browser?.close();
  if (server.listening) await new Promise(done => server.close(done));
}
