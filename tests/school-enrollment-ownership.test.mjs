import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {registrationOwnsEnrollment,planCanonicalSectionChange}=require("../functions/school-enrollment.js");

test("registration-owned enrollment follows its explicit registration ID",()=>{
  assert.equal(registrationOwnsEnrollment("reg-a",{registrationId:"reg-a"},{rosterMode:"selective"}),true);
  assert.equal(registrationOwnsEnrollment("reg-a",{registrationId:"reg-b"},{rosterMode:"section"}),false);
});

test("legacy enrollment without registration ID is owned only when its offering is automatic",()=>{
  assert.equal(registrationOwnsEnrollment("reg-a",{}, {rosterMode:"section"}),true);
  assert.equal(registrationOwnsEnrollment("reg-a",{}, {rosterMode:"legacy"}),true);
  assert.equal(registrationOwnsEnrollment("reg-a",{}, {rosterMode:"selective"}),false);
  assert.equal(registrationOwnsEnrollment("reg-a",{}, null),false);
});

test("canonical section move uses only same-period automatic relationships and rejects conflicts",()=>{
  const scope={schoolId:"s",personId:"p",registrationId:"r",sourceSectionId:"a",sectionId:"b",yearId:"y",termId:"t",programId:"pr"};
  const doc=(id,row)=>({id,data:()=>row});
  const course=(id,sectionId,rosterMode="section")=>doc(id,{schoolId:"s",yearId:"y",termId:"t",programId:"pr",sectionId,rosterMode,status:"active",subjectId:id});
  const row=(id,offeringId,sectionId,overrides={})=>doc(id,{schoolId:"s",personId:"p",yearId:"y",termId:"t",programId:"pr",sectionId,offeringId,status:"active",...overrides});
  const source=row("one","old","a",{registrationId:"r"}),elective=row("two","elective","a"),previous=row("three","previous","a",{termId:"past"});
  const fixture={...scope,enrollments:[source,elective,previous],sourceOfferings:[course("old","a"),course("elective","a","selective")],targetOfferings:[course("new","b"),course("optional","b","selective")],reviewedTargetIds:["new"]};
  const result=planCanonicalSectionChange(fixture);
  assert.deepEqual(result.oldEnrollments.map(x=>x.id),["one"]);
  assert.deepEqual(result.targets.map(x=>x.id),["new"]);
  assert.throws(()=>planCanonicalSectionChange({...fixture,reviewedTargetIds:["stale"]}),/destination classes changed/);
  assert.throws(()=>planCanonicalSectionChange({...fixture,enrollments:[source,row("wrong","old","a",{schoolId:"other"})]}),/inconsistent/);
  assert.throws(()=>planCanonicalSectionChange({...fixture,enrollments:[source,row("wrong","old","a",{registrationId:"different"})]}),/conflicting/);
  assert.throws(()=>planCanonicalSectionChange({...fixture,enrollments:[source,row("duplicate","old","a")]}),/duplicate/);
  assert.throws(()=>planCanonicalSectionChange({...fixture,enrollments:[source,row("historic","new","b",{status:"ended"})]}),/historical review/);
  assert.throws(()=>planCanonicalSectionChange({...fixture,enrollments:[source,row("elective","elective","a",{registrationId:"r"})]}),/selective class/);
});
