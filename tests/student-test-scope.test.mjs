import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {legacyStudentAccountAllowed,isSchoolTestStudent,controlledTestPlacement,testEnrollmentRow}=require("../functions/student-test-scope.js");
function fixture(rows,index=[]){
 return {doc(path){return {get:async()=>({exists:Object.hasOwn(rows,path),data:()=>rows[path]})};},collection(){return {limit(){return {get:async()=>({size:index.length,docs:index.map(row=>({data:()=>row}))})};}};}};
}
test("legacy-only account remains eligible; test and suspended identities cannot regain flat access",async()=>{
 const member="schools/mcs-manila/memberships/u",designation="platform_test_accounts/u",active={schoolId:"mcs-manila",status:"active",roles:["student"]};
 assert.equal(await legacyStudentAccountAllowed({db:fixture({}),uid:"u",schools:[]}),true);
 assert.equal(await legacyStudentAccountAllowed({db:fixture({}),uid:"u",schools:[{schoolId:"pilot",roles:["student"]}]}),false);
 assert.equal(await legacyStudentAccountAllowed({db:fixture({},[{status:"active"}]),uid:"u"}),false);
 assert.equal(await legacyStudentAccountAllowed({db:fixture({[member]:active}),uid:"u"}),true);
 assert.equal(await legacyStudentAccountAllowed({db:fixture({[member]:{...active,status:"suspended"}}),uid:"u"}),false);
 assert.equal(await legacyStudentAccountAllowed({db:fixture({[member]:{...active,testStudentAccess:true}}),uid:"u"}),false);
 for(const status of ["active","retired"]){
  const db=fixture({[member]:active,[designation]:{kind:"student",status}});
  assert.equal(await legacyStudentAccountAllowed({db,uid:"u"}),false);
  assert.equal(await isSchoolTestStudent({db,person:{authUid:"u"}}),true);
 }
 assert.equal(await isSchoolTestStudent({db:fixture({}),person:{testAccount:true}}),true);
 assert.equal(await isSchoolTestStudent({db:fixture({}),person:{authUid:"u"}}),false);
});

test("test placement requires matching active school grant, explicit person flag and active platform designation",()=>{
 const scope={schoolId:"pilot",personId:"p",person:{schoolId:"pilot",kind:"student",status:"active",authUid:"u",testAccount:true},member:{schoolId:"pilot",personId:"p",status:"active",roles:["student"],testStudentAccess:true},designation:{kind:"student",status:"active"}};
 assert.equal(controlledTestPlacement(scope),true);
 for(const change of [{person:{...scope.person,testAccount:false}},{member:{...scope.member,schoolId:"other"}},{member:{...scope.member,personId:"other"}},{member:{...scope.member,testStudentAccess:false}},{member:{...scope.member,status:"suspended"}},{member:{...scope.member,roles:["student","teacher"]}},{designation:{kind:"student",status:"retired"}}])assert.equal(controlledTestPlacement({...scope,...change}),false);
 assert.equal(testEnrollmentRow({testEnrollment:true}),true);assert.equal(testEnrollmentRow({testEnrollment:true,registrationId:"official"}),false);assert.equal(testEnrollmentRow({}),false);
});
