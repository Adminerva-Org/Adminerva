import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {changeStaffAppointment,audienceRoles}=require("../functions/staff-appointments.js");
const schoolId="test-school",root="schools/"+schoolId+"/",personId="staff-person",uid="admin",path=root+"staff_appointments/"+personId;
function fixture(){
 const rows=new Map([
 ["platform_schools/"+schoolId,{state:"active"}],
 [root+"memberships/admin",{schoolId,status:"active",roles:["school_admin"]}],
 [root+"people/"+personId,{schoolId,kind:"staff",status:"active",authUid:"staff"}],
 [root+"memberships/staff",{schoolId,personId,status:"active",roles:["registrar"]}]
 ]);
 const doc=p=>({path:p,id:p.split("/").at(-1),get:async()=>snap(p),collection:n=>({doc:id=>doc(p+"/"+n+"/"+id)})});
 const snap=p=>({exists:rows.has(p),data:()=>rows.get(p)});
 const tx={get:async ref=>snap(ref.path),create:(ref,v)=>{assert.equal(rows.has(ref.path),false);rows.set(ref.path,v);},set:(ref,v)=>rows.set(ref.path,v)};
 const db={doc,runTransaction:async fn=>fn(tx)};
 const ctx={schoolId,uid},fields={action:"save_staff_appointment",expectedRevision:0,classification:"both",managementLevel:"middle",positionTitle:"Subject Area Coordinator"};
 return {rows,db,tx,ctx,fields,change:(input,context=ctx)=>changeStaffAppointment({db,ctx:context,personId,input,stamp:()=>123}),groups:()=>audienceRoles({db,tx,schoolId,uid:"staff",membership:rows.get(root+"memberships/staff"),roles:["registrar"]})};
}
test("verified personnel lifecycle is revisioned and does not grant membership permissions",async()=>{
 const f=fixture();
 assert.deepEqual(await f.groups(),["registrar"]);
 await f.change(f.fields);
 assert.deepEqual(await f.groups(),["registrar","faculty","non_teaching","middle_management"]);
 assert.deepEqual(f.rows.get(root+"memberships/staff").roles,["registrar"]);
 assert.equal(f.rows.get(path+"/revisions/1").actorUid,uid);
 await assert.rejects(f.change(f.fields),/changed/);
 await f.change({action:"end_staff_appointment",expectedRevision:1});
 assert.deepEqual(await f.groups(),["registrar"]);
 assert.equal(f.rows.get(path+"/revisions/1").status,"active");
 assert.equal(f.rows.get(path+"/revisions/2").status,"ended");
 await f.change({...f.fields,expectedRevision:2,classification:"non_teaching",managementLevel:"none",positionTitle:"Finance staff"});
 assert.deepEqual(await f.groups(),["registrar","non_teaching"]);
});
test("no inferred management, no platform override, cross-school or archived personnel",async()=>{
 const f=fixture();
 await assert.rejects(f.change(f.fields,{...f.ctx,platformOverride:true}),/actual School Administrator/);
 await assert.rejects(f.change(f.fields,{...f.ctx,uid:"staff"}),/access has changed/);
 await assert.rejects(f.change({...f.fields,positionTitle:""}),/officially designated/);
 f.rows.get(root+"people/"+personId).status="archived";
 await assert.rejects(f.change(f.fields),/active staff person/);
 f.rows.get(root+"people/"+personId).status="active";
 f.rows.get(root+"people/"+personId).schoolId="other-school";
 await assert.rejects(f.change(f.fields),/active staff person/);
});

test("actual school admin can prepare appointments in a designated draft demo without activating accounts",async()=>{
 const f=fixture();
 const school={tenantPurpose:"demo",state:"draft",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"};
 f.rows.set("platform_schools/"+schoolId,school);
 f.rows.get(root+"memberships/staff").status="suspended";
 await assert.rejects(f.change(f.fields),/access has changed/);
 const ctx={...f.ctx,demoDraftPreparation:true};
 await assert.rejects(f.change(f.fields,{...ctx,platformOverride:true}),/actual School Administrator/);
 await f.change(f.fields,ctx);
 assert.equal(f.rows.get(path).status,"active");
 assert.equal(f.rows.get(root+"memberships/staff").status,"suspended");
 f.rows.set("platform_schools/"+schoolId,{...school,tenantPurpose:null});
 await assert.rejects(f.change({...f.fields,expectedRevision:1},ctx),/access has changed/);
});

test("explicit scoped academic approval authority depends on current staff appointment and exact date range",()=>{
 const {normalizeAssignments,activeAssignment}=require("../functions/school-academic-authority.js");
 const assignment={kind:"sac",scopeId:"math",effectiveFrom:100,effectiveUntil:200};
 const member={schoolId,personId,status:"active",roles:["teacher"]};
 const person={schoolId,kind:"staff",status:"active",authUid:"staff"};
 const appointment={schoolId,personId,status:"active",revision:2,managementLevel:"middle",positionTitle:"SAC"};
 const authority={schoolId,personId,revision:1,appointmentRevision:2,assignments:[assignment]};
 const args={schoolId,uid:"staff",member,person,appointment,authority,kind:"sac",scopeId:"math",now:150};
 assert.equal(activeAssignment(args).authorityRevision,1);
 for(const change of [{scopeId:"english"},{now:200},{now:99},{authority:null},{appointment:{...appointment,revision:3}},{appointment:{...appointment,status:"ended"}},{member:{...member,schoolId:"other"}},{person:{...person,authUid:"different"}},{member:{...member,roles:["student"]}}])assert.equal(activeAssignment({...args,...change}),null);
 assert.equal(activeAssignment({...args,kind:"principal",scopeId:null,authority:{...authority,assignments:[{...assignment,kind:"principal",scopeId:null}]}}),null);
 assert.throws(()=>normalizeAssignments([assignment,assignment]));
 assert.throws(()=>normalizeAssignments([{...assignment,scopeId:null}]));
});
test("academic authority grant is revisioned, audited, scoped and denies platform or self-grants",async()=>{
 const {changeAcademicAuthority}=require("../functions/school-academic-authority.js");
 const f=fixture();
 await f.change(f.fields);
 f.rows.set(root+"subjects/math",{schoolId,status:"active"});
 const input={expectedRevision:0,expectedAppointmentRevision:1,confirmReviewed:true,reason:"Official school designation",assignments:[{kind:"sac",scopeId:"math",effectiveFrom:100,effectiveUntil:200}]};
 const run=(payload=input,ctx={...f.ctx,roles:["school_admin"]})=>changeAcademicAuthority({db:f.db,ctx,personId,input:payload,stamp:()=>123});
 const grant=await run();assert.equal(grant.authority.revision,1);
 assert.equal(f.rows.get(path+"/academic_approval_authority/current/revisions/1").reason,input.reason);
 await assert.rejects(run(),/changed/);
 await assert.rejects(run({...input,expectedRevision:1},{...f.ctx,roles:["school_admin"],platformOverride:true}),/actual School Administrator/);
 await assert.rejects(run({...input,expectedRevision:1,assignments:[{...input.assignments[0],scopeId:"foreign"}]}),/unavailable/);
 f.rows.get(root+"memberships/admin").personId=personId;
 await assert.rejects(run({...input,expectedRevision:1}),/own academic/);
});
