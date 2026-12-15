import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
const source=await readFile(new URL("../js/school-admin/academic-configuration.mjs",import.meta.url),"utf8");
const html=await readFile(new URL("../school-academic-configuration.html",import.meta.url),"utf8");
const start=source.indexOf('el("ac-offering-form").addEventListener("submit",async event=>{');
const end=source.indexOf('el("ac-offering-subject-list").addEventListener',start);
const handler=source.slice(start,end);
function fixture({failAt=0,changeLeaseAt=0,existing=[],preview=false,refresh=true}={}){
  let submit,leaseChecks=0,busy=false,refreshes=0,notice="";
  const calls=[],offerings=[],button={},data={programId:"shs",yearId:"sy",termId:"t2",sectionId:"quartz",rosterMode:"section"};
  const ids=["math","english","science"],form={reportValidity:()=>true,querySelector:()=>button};
  const scope={lease:()=>({schoolId:"demo"}),assertLease:()=>{if(++leaseChecks===changeLeaseAt)throw Error("School changed");}};
  const context={el:()=>({addEventListener:(_name,fn)=>submit=fn}),picker:{scope},catalogReady:true,
    get busy(){return busy;},offeringCoordinates:()=>data,checkedOfferingSubjects:()=>ids,
    existingOffering:(_data,id)=>existing.includes(id),subjects:ids.map(id=>({id,name:id})),
    inSystemAdminPreview:()=>preview,document:{getElementById:()=>({dataset:{}})},offerings,
    renderCatalog:()=>{},syncWizard:()=>{},setBusy:value=>busy=value,say:message=>notice=message,notify:()=>{},
    friendlyError:error=>error.message,scoped:async(action,payload)=>{
      calls.push({action,payload});if(calls.length===failAt)throw Error("Uncertain write");
      return {autoEnrolled:2};
    },load:async()=>{refreshes++;return refresh;},Date};
  runInNewContext(handler,context);
  return {run:()=>submit({preventDefault(){},currentTarget:form}),calls,offerings,get refreshes(){return refreshes;},get notice(){return notice;},get busy(){return busy;}};
}
test("checkbox picker retains canonical single-offering endpoint and cache-safe entrypoint",()=>{
  assert.match(html,/id="ac-offering-subject-list"/);
  assert.match(html,/id="ac-offering-select-visible"/);
  assert.match(html,/academic-configuration\.mjs\?v=20261215-bulk-offerings1/);
  assert.match(source,/input\.type="checkbox"/);
  assert.match(source,/Archived — restore existing/);
  assert.match(source,/Already offered/);
  assert.doesNotMatch(html,/select name="subjectId"/);
});
test("multiple selected subjects save independently, skipping known duplicates",async()=>{
  const f=fixture({existing:["english"]});await f.run();
  assert.deepEqual(f.calls.map(c=>c.payload.subjectId),["math","science"]);
  for(const call of f.calls){assert.equal(call.action,"create_offering");assert.equal(call.payload.sectionId,"quartz");assert.equal(call.payload.termId,"t2");}
  assert.equal(f.refreshes,1);assert.match(f.notice,/2 of 2 class offerings confirmed saved/);assert.equal(f.busy,false);
});
test("uncertain write stops remaining submissions and refreshes before retry",async()=>{
  const f=fixture({failAt:2});await f.run();
  assert.deepEqual(f.calls.map(c=>c.payload.subjectId),["math","english"]);
  assert.equal(f.refreshes,1);assert.match(f.notice,/1 of 3 class offerings confirmed saved/);assert.match(f.notice,/Review the refreshed list/);
});
test("expired school lease stops the batch before the next write",async()=>{
  const f=fixture({changeLeaseAt:2});await f.run();
  assert.equal(f.calls.length,1);assert.match(f.notice,/School changed/);
});
test("preview creates distinct temporary offerings and performs no server writes",async()=>{
  const f=fixture({preview:true});await f.run();
  assert.equal(f.calls.length,0);assert.equal(f.offerings.length,3);
  assert.equal(new Set(f.offerings.map(o=>o.offeringId)).size,3);
});
test("refresh failure instructs operator to reload before another create",async()=>{
  const f=fixture({failAt:2,refresh:false});await f.run();assert.match(f.notice,/Reload to verify/);
});
