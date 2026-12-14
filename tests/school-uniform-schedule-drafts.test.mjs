import test from "node:test";
import assert from "node:assert/strict";
import uniform from "../functions/school-uniform-schedule-drafts.js";
const schoolId="a",yearId="y",termId="t",sectionId="s";
const active={schoolId,status:"active"},args={schoolId,yearId,termId,sectionId,year:{...active,id:yearId},term:{...active,id:termId,yearId,programId:"p",startDate:"2026-11-01",endDate:"2027-03-31"},section:{...active,id:sectionId,programId:"p"},program:{...active,id:"p"}};
const scope=uniform.verifyUniformScope(args);
const settings={weekdays:{mon:"Regular uniform",wed:"PE attire"},overrides:[{date:"2026-12-14",label:"Activity attire",reason:"Reviewed exception"}],sourceReference:"Source schedule"};
test("verified section and term; configurable weekdays and override",()=>{
 const v=uniform.normalizeUniformDraft(settings,scope);assert.equal(v.weekdays.wed,"PE attire");assert.equal(v.overrides.length,1);
 assert.equal(uniform.projectUniformDraft(null,scope).state,"draft");
});
test("foreign school, mismatched program and inactive section blocked",()=>{
 assert.throws(()=>uniform.verifyUniformScope({...args,section:{...args.section,schoolId:"b"}}));
 assert.throws(()=>uniform.verifyUniformScope({...args,section:{...args.section,programId:"other"}}));
 assert.throws(()=>uniform.verifyUniformScope({...args,section:{...args.section,status:"archived"}}));
});
test("invalid, duplicate or outside-term dates rejected",()=>{
 for(const date of ["2026-02-30","2027-04-01"])assert.throws(()=>uniform.normalizeUniformDraft({...settings,overrides:[{...settings.overrides[0],date}]},scope));
 assert.throws(()=>uniform.normalizeUniformDraft({...settings,overrides:[settings.overrides[0],settings.overrides[0]]},scope));
 assert.throws(()=>uniform.normalizeUniformDraft(settings,{...scope,startDate:null}));
 assert.throws(()=>uniform.normalizeUniformDraft({...settings,weekdays:{bad:"x"}},scope));
});
test("foreign or activated records cannot become a draft",()=>{
 const row={schoolId,yearId,termId,sectionId,revision:1,state:"draft",settings};
 assert.equal(uniform.projectUniformDraft(row,scope).revision,1);
 assert.throws(()=>uniform.projectUniformDraft({...row,schoolId:"b"},scope));
 assert.throws(()=>uniform.projectUniformDraft({...row,state:"approved"},scope));
});

test("shortened or undated term permits correction of saved exceptions, not resaving them",()=>{
 const row={schoolId,yearId,termId,sectionId,revision:3,state:"draft",settings};
 for(const changed of [{...scope,endDate:"2026-12-01"},{...scope,startDate:null}]){
  const prior=uniform.projectUniformDraft(row,changed);
  assert.equal(prior.revision,3);
  assert.deepEqual(prior.outOfBoundsDates,["2026-12-14"]);
  assert.equal(prior.settings.overrides.length,1);
  assert.throws(()=>uniform.normalizeUniformDraft(prior.settings,changed));
  assert.deepEqual(uniform.normalizeUniformDraft({...prior.settings,overrides:[]},changed).overrides,[]);
 }
 assert.throws(()=>uniform.projectUniformDraft({...row,settings:{...settings,overrides:[{...settings.overrides[0],date:"2026-02-30"}]}},scope));
});
