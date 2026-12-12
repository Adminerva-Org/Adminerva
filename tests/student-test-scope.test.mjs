import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {legacyStudentAccountAllowed,isSchoolTestStudent}=require("../functions/student-test-scope.js");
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
