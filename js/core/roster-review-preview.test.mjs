import test from "node:test";
import assert from "node:assert/strict";
import {parseRosterReviewInput as parse,inspectRosterCandidate as inspect,rosterPlacementCatalog,resolveRosterPlacementTarget,classifyRosterPlacement} from "./roster-review-preview.mjs";
test("TSV retains leading zeroes and optional source name",()=>{
 assert.deepEqual(parse("LRN\tStudent number\tName\r\n000000000001\t00-000001\tExample Learner"),[{lrn:"000000000001",studentNumber:"00-000001",sourceName:"Example Learner"}]);
 assert.throws(()=>parse(Array(51).fill("1\t2").join("\n")),/50/);
 assert.throws(()=>parse("1,2"),/tab-separated/);
});
const row={studentNumber:"00-000001",sourceName:"Example Source"};
const fixture={person:{personId:"person-a",studentNumber:row.studentNumber,displayName:"Example Current",status:"active",revision:3,accountLinked:true,primaryGuardianEmail:"private@example.invalid"},historySection:"registrations",nextCursors:{registrations:null},registrations:[{status:"active",registrationId:"reg-a",yearName:"2026-2027",termName:"Semester 2",sectionName:"Example",revision:1},{status:"ended",registrationId:"reg-b"}]};
test("projection excludes unrelated fields and never authorizes changes",async()=>{
 const value=await inspect({row,personId:"person-a",invoke:async(action,input)=>{assert.equal(action,"student_file");assert.equal(input.historySection,"registrations");return fixture;}});
 assert.equal(value.nameState,"review_difference");assert.equal(value.placements.length,1);assert.equal(value.applyAuthorized,false);
 assert.ok(!JSON.stringify(value).includes("private@example.invalid"));assert.ok(!JSON.stringify(value).includes(row.studentNumber));
});
test("record mismatch stops review; paginated history stays partial",async()=>{
 await assert.rejects(inspect({row,personId:"different",invoke:async()=>fixture}),/verified/);
 const v=await inspect({row,personId:"person-a",invoke:async()=>({...fixture,nextCursors:{registrations:"next"}})});
 assert.equal(v.historyPartial,true);
});

const catalog={schoolId:"school-a",years:[{id:"y",name:"Year"}],programs:[{id:"p",name:"Program"},{id:"q",name:"Other program"}],
 terms:[{id:"t",yearId:"y",programId:"p",name:"Semester"}],sections:[{id:"s",programId:"p",name:"Same name"},{id:"other",programId:"p",name:"Same name"},{id:"foreign-program",programId:"q",name:"Other"}]};
const target=resolveRosterPlacementTarget(rosterPlacementCatalog(catalog,"school-a"),"t","s");
const registration={yearId:"y",programId:"p",termId:"t",sectionId:"s",registrationId:"reg-a",revision:2,status:"active"};
const complete={recordActive:true,historyPartial:false};
test("catalog selection uses exact IDs, never labels or foreign school",()=>{
 assert.deepEqual(target,{schoolId:"school-a",yearId:"y",programId:"p",termId:"t",sectionId:"s"});
 assert.throws(()=>rosterPlacementCatalog(catalog,"school-b"),/context mismatch/);
 assert.throws(()=>rosterPlacementCatalog({...catalog,sections:[catalog.sections[0],catalog.sections[0]]},"school-a"),/identity/);
 const c=rosterPlacementCatalog(catalog,"school-a");
 assert.throws(()=>resolveRosterPlacementTarget(c,"t","foreign-program"),/compatible/);
 assert.throws(()=>resolveRosterPlacementTarget(c,"t",""),/compatible/);
 assert.equal(resolveRosterPlacementTarget(c,"",""),null);
});
test("placement classification is conservative and read-only",()=>{
 const compare=(rows,options=complete)=>classifyRosterPlacement(rows,target,options);
 assert.equal(compare([registration]),"matching_registration_snapshot");
 assert.equal(compare([{...registration,sectionId:"other"}]),"different_placement");
 assert.equal(compare([{...registration,status:"ended"}]),"no_active_target_period");
 assert.equal(compare([{...registration,termId:"earlier"}]),"no_active_target_period");
 assert.equal(compare([registration,{...registration,registrationId:"reg-b",sectionId:"other"}]),"multiple_active_placements");
 assert.equal(compare([registration],{...complete,historyPartial:true}),"incomplete_history");
 assert.equal(compare([registration],{...complete,recordActive:false}),"inactive_person");
 assert.equal(compare([{...registration,revision:null}]),"registration_integrity_review");
 assert.equal(classifyRosterPlacement([registration],null,complete),"not_compared");
});
test("matching target does not authorize apply or imply participation",async()=>{
 const v=await inspect({row,personId:"person-a",target,invoke:async()=>({...fixture,registrations:[registration]})});
 assert.equal(v.placementState,"matching_registration_snapshot");
 assert.equal(v.applyAuthorized,false);
 assert.equal(v.placements.length,1);
});
