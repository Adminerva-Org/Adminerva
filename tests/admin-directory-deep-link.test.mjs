import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

test("verified directory workflow follows fragments and keeps repeat links synchronized",()=>{
  const source=readFileSync(new URL("../js/school-admin/people-access.mjs",import.meta.url),"utf8");
  const shell=readFileSync(new URL("../js/school-admin/workflow-shell.mjs",import.meta.url),"utf8");
  const start=source.indexOf("function setTab("),end=source.indexOf("const directoryTabs=",start);
  const listenerStart=source.indexOf('window.addEventListener("hashchange"');
  const listenerEnd=source.indexOf("\n});",listenerStart)+4;
  assert.ok(start>=0&&end>start&&listenerStart>=0&&listenerEnd>listenerStart);
  const names=["overview","people","import","invites","classes","access"];
  const panels=new Map(names.map(name=>["pa-"+name,{hidden:name!=="people"}]));
  const buttons=names.map(name=>({dataset:{tab:name},selected:name==="people",setAttribute(key,value){if(key==="aria-selected")this.selected=value==="true";}}));
  const current=()=>buttons.find(button=>button.selected).dataset.tab;
  const handlers={},events=[],loads=[],location=new URL("https://example.test/people-access.html?schoolId=school-a");
  const context={URL,Event:class{constructor(type){this.type=type;}},location,
    history:{state:null,replaceState(_state,_title,url){location.href=url.href;}},
    window:{addEventListener(name,handler){handlers[name]=handler;},dispatchEvent(event){events.push(event.type);}},
    schoolReady:false,workspace:{hidden:false},canonicalClassMode:false,tabNames:new Set(names),
    document:{querySelectorAll:()=>buttons},get:id=>panels.get(id),activeTab:current,
    rememberTab:()=>{},loadSelectedTab:name=>loads.push(name)};
  runInNewContext(source.slice(start,end)+source.slice(listenerStart,listenerEnd)+"\nthis.selectTab=setTab;",context);
  location.hash="#classes";handlers.hashchange();assert.equal(current(),"people");assert.deepEqual(loads,[]);
  context.schoolReady=true;context.workspace.hidden=true;handlers.hashchange();assert.equal(current(),"people");
  context.workspace.hidden=false;handlers.hashchange();assert.equal(current(),"classes");assert.equal(panels.get("pa-classes").hidden,false);
  handlers.hashchange();assert.deepEqual(loads,["classes"]);
  context.selectTab("overview");assert.equal(location.hash,"#overview");assert.equal(current(),"overview");
  assert.ok(events.includes("adminerva:directory-tab-changed"));
  location.hash="#classes";handlers.hashchange();assert.equal(current(),"classes");
  location.hash="#unknown";handlers.hashchange();assert.equal(current(),"classes");
  location.hash="";handlers.hashchange();assert.equal(current(),"people");
  assert.equal(location.searchParams.get("schoolId"),"school-a");
  assert.match(shell,/window\.addEventListener\("adminerva:directory-tab-changed",render\)/);
});
