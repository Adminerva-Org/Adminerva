import test from "node:test";
import assert from "node:assert/strict";
import {canonicalLessonKey,schoolLessonEnvelope,decodeSchoolLesson,chooseLessonStore} from "../js/lesson-review/school-lesson-model.mjs";
const context={schoolId:"school-a",roles:["teacher"],compatibilityMode:"legacy_allowed"};
const plan={school_year:"2026-2027",grade_level:"Grade 11",subject_title:"A-B",academic_term:"FIRST SEMESTER/FIRST QUARTER",course_week:"Week 2",school_id:"school-a",sessions:[{session_name:"Session 1",objectives:"Practice"}],weekly_overview:{topic:"Algorithms"},ownerUid:"teacher-a",timestamp:"old"};
test("canonical identity uses the existing migration format and retains punctuation",()=>{
 assert.equal(canonicalLessonKey(plan),JSON.stringify(["2026-2027","Grade 11","A-B","FIRST SEMESTER/FIRST QUARTER","Week 2"]));
 assert.notEqual(canonicalLessonKey(plan),canonicalLessonKey({...plan,subject_title:"AB"}));
 assert.throws(()=>canonicalLessonKey({...plan,course_week:""}));
});
test("canonical storage preserves content and strips personal record metadata",()=>{
 const content=schoolLessonEnvelope(plan,"school-a");
 assert.equal(content.schema,"adminerva-school-lesson-v1");
 assert.deepEqual(content.plan.sessions,plan.sessions);
 assert.equal(content.plan.ownerUid,undefined);
 assert.equal(content.plan.timestamp,undefined);
 assert.throws(()=>schoolLessonEnvelope(plan,"school-b"),/different school/);
 const resource={kind:"lesson",resourceId:"lesson-a",clientKey:canonicalLessonKey(plan),ownerUid:"teacher-a",revision:3,canEdit:true,content};
 const decoded=decodeSchoolLesson(resource,"school-a");
 assert.equal(decoded.version,3);
 assert.equal(decoded.canonicalLesson.schoolId,"school-a");
 assert.equal(decoded.canonicalLesson.clientKey,resource.clientKey);
 assert.throws(()=>decodeSchoolLesson(resource,"school-b"));
 assert.throws(()=>decodeSchoolLesson({...resource,canEdit:false},"school-a"));
});
test("school mode is explicit in compatibility schools and mandatory in canonical-only schools",()=>{
 assert.equal(chooseLessonStore({context,legacyRole:"teacher"}),"legacy");
 assert.equal(chooseLessonStore({context,legacyRole:"teacher",requested:true}),"school");
 assert.equal(chooseLessonStore({context:{...context,compatibilityMode:"v4_only"},legacyRole:"teacher"}),"school");
 assert.equal(chooseLessonStore({context,legacyRole:null}),"school");
 assert.throws(()=>chooseLessonStore({context:null,legacyRole:"teacher",loaded:{schoolId:"school-a"}}));
 assert.throws(()=>chooseLessonStore({context,legacyRole:"teacher",requested:true,draftSchoolId:"school-b"}),/another school/);
 assert.throws(()=>chooseLessonStore({context,legacyRole:"teacher",loaded:{schoolId:"school-b"}}),/another school/);
 assert.throws(()=>chooseLessonStore({context:{...context,roles:["student"]},legacyRole:null}));
});
