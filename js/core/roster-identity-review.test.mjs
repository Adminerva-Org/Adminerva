import test from "node:test";
import assert from "node:assert/strict";
import {reviewRosterIdentities as review} from "./roster-identity-review.mjs";
const schoolId="school-a",row={lrn:"000000000001",studentNumber:"00-000001"};
function context(overrides={}){
 const calls=[];
 const ctx={schoolId,rows:[row],stillCurrent:()=>true,read:async input=>{
  calls.push(input);
  if(input.action==="find_student_by_lrn")return {state:"found",personId:"person-a",studentNumber:row.studentNumber};
  if(input.action==="get_registrar_profile")return {schoolId,personId:"person-a",revision:2,profile:{lrn:row.lrn,lrnState:"verified"}};
  return {personId:"person-a",partial:false,issues:[]};
 },...overrides};return {ctx,calls};
}
test("candidate remains review-only; output omits identifiers",async()=>{
 const {ctx,calls}=context(),r=await review(ctx);
 assert.equal(r.rows[0].state,"identity_candidate_needs_pilot_placement_review");
 assert.equal(r.applyAuthorized,false);assert.equal(r.productionWrites,false);
 assert.equal(calls.length,3);assert.ok(calls.every(c=>c.schoolId===schoolId));
 assert.ok(!JSON.stringify(r).includes(row.lrn));assert.ok(!JSON.stringify(r).includes(row.studentNumber));
});
test("duplicate and name-only rows never query",async()=>{
 const {ctx,calls}=context({rows:[row,row,{name:"Synthetic Learner"}]});
 const r=await review(ctx);assert.deepEqual(r.rows.map(x=>x.state),["duplicate_source_identifier","duplicate_source_identifier","missing_or_invalid_identifiers"]);
 assert.equal(calls.length,0);
});
test("conflicting school number stops before profile lookup",async()=>{
 let count=0;const {ctx}=context({read:async()=>{count++;return {state:"found",personId:"person-a",studentNumber:"other"};}});
 assert.equal((await review(ctx)).rows[0].state,"identifier_conflict");assert.equal(count,1);
});
test("school context change aborts without a result",async()=>{
 let current=true;const {ctx}=context({stillCurrent:()=>current,read:async()=>{current=false;return {state:"not_found"};}});
 await assert.rejects(review(ctx),/context changed/);
});
test("cross-school profile and incomplete readiness fail closed",async()=>{
 const a=context();const read=a.ctx.read;
 a.ctx.read=async v=>v.action==="get_registrar_profile"?{...(await read(v)),schoolId:"school-b"}:read(v);
 await assert.rejects(review(a.ctx),/context mismatch/);
 const b=context();const read2=b.ctx.read;
 b.ctx.read=async v=>v.action==="student_record_readiness"?{personId:"person-a",partial:true,issues:[]}:read2(v);
 assert.equal((await review(b.ctx)).rows[0].state,"canonical_record_review_required");
});
