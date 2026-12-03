import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const {deploymentAuditReason}=require("../functions/school-assessments.js");
test("routine assessment actions accept no reason and still produce audit context",()=>{
 for(const action of ["update_settings","close","reopen","archive","restore_archive"])assert.ok(deploymentAuditReason(undefined,action).length>=12);
 assert.equal(deploymentAuditReason("Class moved","update_settings"),"Class moved");
 assert.throws(()=>deploymentAuditReason("x".repeat(1001),"close"),/1,000/);
});
test("exceptional cancellation and teacher-controlled access changes require meaningful reasons",()=>{
 assert.throws(()=>deploymentAuditReason(undefined,"cancel"),/cancellation/);
 assert.throws(()=>deploymentAuditReason("short","update_settings",{accessChanged:true}),/access policy/);
 assert.equal(deploymentAuditReason("Corrected exam access policy","update_settings",{accessChanged:true}),"Corrected exam access policy");
});
test("roster synchronization retains authorization and revision checks and separates source changes",()=>{
 const source=readFileSync(new URL("../functions/school-academics.js",import.meta.url),"utf8");
 const section=source.slice(source.indexOf('if(input.action==="set_offering_roster_mode")'),source.indexOf('if(input.action==="review_student_section_placement")'));
 assert.match(section,/checkWriteAuthority\(tx\)/);
 assert.match(section,/revision!==expectedRevision/);
 assert.match(section,/currentMode!==requestedMode&&\(!suppliedReason\|\|suppliedReason.length<12\)/);
 assert.match(section,/Official roster synchronized/);
 assert.match(section,/ended enrollment history/);
});
