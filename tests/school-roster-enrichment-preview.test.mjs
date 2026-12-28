import test from "node:test";
import assert from "node:assert/strict";
import model from "../functions/school-roster-enrichment-preview.js";
const {missingLrnReview:review}=model;
const person={schoolId:"school-a",personId:"p-a",kind:"student",status:"active",studentNumber:"00-000001"};
const args={schoolId:"school-a",studentNumber:person.studentNumber,claimExists:false,people:[person],profile:null};
test("unique active exact number gives review only",()=>{
 assert.deepEqual(review(args),{state:"missing_lrn_review",personId:"p-a",profileRevision:0,applyAuthorized:false});
 assert.equal(review({...args,profile:{schoolId:"school-a",personId:"p-a",revision:2,lrnState:"unrecorded"}}).profileRevision,2);
});
test("any claim or existing LRN blocks enrichment",()=>{
 assert.equal(review({...args,claimExists:true}).state,"lrn_claim_review");
 assert.equal(review({...args,profile:{schoolId:"school-a",personId:"p-a",revision:2,lrn:"000000000001"}}).state,"existing_lrn_review");
});
test("cross-school, ambiguous and inactive candidates fail closed",()=>{
 assert.equal(review({...args,people:[person,person]}).state,"student_number_ambiguous");
 assert.equal(review({...args,people:[{...person,schoolId:"school-b"}]}).state,"student_number_conflict");
 assert.equal(review({...args,people:[{...person,status:"archived"}]}).state,"student_number_conflict");
 assert.equal(review({...args,profile:{schoolId:"school-b",personId:"p-a",revision:1}}).state,"profile_conflict");
});
