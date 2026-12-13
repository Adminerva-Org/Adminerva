import test from "node:test";
import assert from "node:assert/strict";
import {parseRosterReviewInput as parse,inspectRosterCandidate as inspect} from "./roster-review-preview.mjs";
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
