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
  assert.match(html,/academic-configuration\.mjs\?v=20261215-calendar3/);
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

import {suggestedSectionId,filterSections,SHS_LABEL_GROUPS} from "../js/school-admin/section-presentation.mjs";
test("new section codes are compact, collision-aware, and independent of pathway text",()=>{
 const data={programId:"shs",programCode:"shs",levelCode:"11",name:"Quartz",pathway:"TechPro - ICT Support and Computer Programming Technologies"};
 assert.equal(suggestedSectionId(data),"shs_11_Quartz");
 assert.equal(suggestedSectionId({...data,pathway:"Academic - STEM"}),"shs_11_Quartz");
 const long={...data,name:"A very long section name with many descriptive words"};
 assert.ok(suggestedSectionId(long).length<=48);
 const prior=[{id:"shs_11_Quartz"},{id:suggestedSectionId(data,[{id:"shs_11_Quartz"}])}];
 const next=suggestedSectionId(data,prior);
 assert.ok(!prior.some(item=>item.id===next));
 assert.match(source,/if\(editingCatalog\?\.kind==="sections"\)\{field\.value=editingCatalog\.item\.id;field\.readOnly=true;return;\}/);
});
test("section search keeps division scope and sorts grades numerically without changing records",()=>{
 const rows=[{id:"a",programId:"jhs",gradeLevel:"10",name:"Pearl"},{id:"b",programId:"jhs",gradeLevel:"9",name:"Amethyst"},{id:"c",programId:"shs",gradeLevel:"11",name:"Quartz",pathway:"TechPro - ICT"}];
 assert.deepEqual(filterSections(rows,{division:"jhs"}).map(x=>x.id),["b","a"]);
 assert.deepEqual(filterSections(rows,{query:"techpro"}).map(x=>x.id),["c"]);
 assert.deepEqual(rows.map(x=>x.id),["a","b","c"]);
});
test("optional legacy and strengthened labels fit the existing pathway contract",()=>{
 assert.equal(SHS_LABEL_GROUPS.length,3);
 for(const [,labels] of SHS_LABEL_GROUPS)for(const label of labels)assert.ok(label.length<=80);
 assert.match(html,/ac-pathway-suggestions/);
 assert.match(html,/ac-section-filter-division/);
});

import {periodContext,periodReview} from "../js/school-admin/academic-period-review.mjs";
test("period suggestion follows the selected school's saved year and division, not a SHS name",()=>{
 const rows=[{yearId:"2026",programId:"shs",periodType:"term",sequence:1,status:"active"},{yearId:"2026",programId:"other",periodType:"semester",sequence:1,status:"active"},{yearId:"2025",programId:"shs",periodType:"semester",sequence:1,status:"active"},{yearId:"2026",programId:"shs",periodType:"quarter",sequence:1,status:"archived"}];
 assert.equal(periodContext(rows,"2026","shs").preferredType,"term");
 assert.equal(periodContext(rows,"2025","shs").preferredType,"semester");
 assert.equal(periodContext(rows,"2026","other").preferredType,"semester");
 assert.equal(periodContext(rows,"2027","shs").preferredType,null);
});
test("calendar review recognizes three terms, semesters, missing sequences and mixed types without enforcing counts",()=>{
 const make=(type,seq)=>({yearId:"sy",programId:"shs",periodType:type,sequence:seq,status:"active",startDate:"2026-06-08",endDate:"2027-04-08"});
 assert.deepEqual(periodReview([1,2,3].map(n=>make("term",n)),"sy","shs").notes,[]);
 assert.deepEqual(periodReview([1,2].map(n=>make("semester",n)),"sy","shs").notes,[]);
 assert.deepEqual(periodReview([1,2,3,4,5].map(n=>make("custom",n)),"sy","shs").notes,[]);
 assert.match(periodReview([make("term",1),make("term",3)],"sy","shs").notes.join(" "),/missing sequence 2/);
 assert.match(periodReview([make("term",1),make("term",1),make("semester",1)],"sy","shs").notes.join(" "),/Multiple period types coexist.*duplicate period numbers/);
 assert.match(periodReview([make("term",1)],"sy","shs").notes.join(" "),/not a requirement/);
});
