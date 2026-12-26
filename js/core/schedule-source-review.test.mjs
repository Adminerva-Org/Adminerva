import test from "node:test";
import assert from "node:assert/strict";
import {reviewScheduleCandidates as review,compareScheduleSourceSides} from "./schedule-source-review.mjs";
const scope={schoolId:"school-a",yearId:"year-a",termId:"term-a"};
const o={...scope,status:"active",offeringId:"off-a",sectionId:"sec-a",subjectId:"sub-a",teacherUids:["teacher-a"]};
const row={kind:"instruction",offeringId:o.offeringId,sectionId:o.sectionId,subjectId:o.subjectId,teacherUid:"teacher-a",aliasReviewed:true,timeReviewed:true,day:"mon",startTime:"08:00",endTime:"09:00",room:"101"};
const args={...scope,offerings:[o],existing:[],rows:[row]};
test("review only; missing alias or time review blocks",()=>{
 assert.equal(review(args).rows[0].state,"candidate_needs_official_review");
 assert.equal(review({...args,rows:[{...row,timeReviewed:false}]}).rows[0].state,"review_required");
 assert.equal(review({...args,rows:[{...row,startTime:"8:00"}]}).rows[0].state,"review_required");
 assert.equal(review(args).applyAuthorized,false);
});
test("candidate conflicts and current exact match",()=>{
 assert.ok(review({...args,rows:[row,row]}).rows.every(r=>r.issues.includes("candidate_section_conflict")));
 const existing=[{...o,revision:2,meetings:[row]}];
 assert.equal(review({...args,existing}).rows[0].state,"already_present");
 assert.equal(review({...args,existing}).rows[0].expectedRevision,2);
 assert.ok(review({...args,existing,rows:[{...row,startTime:"08:30",endTime:"09:30"}]}).rows[0].issues.includes("current_teacher_conflict"));
});
test("foreign snapshots and noninstruction fail closed",()=>{
 assert.throws(()=>review({...args,offerings:[{...o,schoolId:"school-b"}]}),/scope/);
 assert.equal(review({...args,rows:[{...row,kind:"assembly"}]}).rows[0].state,"review_required");
});

test("canonical weekday codes only",()=>{assert.equal(review({...args,rows:[{...row,day:"monday"}]}).rows[0].state,"review_required");assert.equal(review({...args,rows:[{...row,day:"sun"}]}).rows[0].state,"review_required");});

test("class and teacher extracts expose one-sided and duplicate meetings without apply",()=>{
 const second={...row,day:"tue"},third={...row,day:"wed"};
 const result=compareScheduleSourceSides([row,second],[{...row,room:" 101 "},third]);
 assert.deepEqual(result.counts,{both_sources:1,class_only:1,teacher_only:1,duplicate_source:0});
 assert.equal(result.applyAuthorized,false);
 assert.equal(compareScheduleSourceSides([row,row],[row]).rows[0].state,"duplicate_source");
 assert.throws(()=>compareScheduleSourceSides([row],[{...row,startTime:"8:00"}]),/valid meeting/);
 assert.throws(()=>compareScheduleSourceSides([], [row]),/valid meeting/);
 assert.equal(compareScheduleSourceSides([row],[{...row,room:""}]).counts.both_sources,0);
});
