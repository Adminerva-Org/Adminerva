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

test("display-operation assignment is explicit, revisioned and cleared on appointment end",async()=>{
 const f=fixture();
 const save=await f.change({...f.fields,displayDepartments:["finance","library"]});
 assert.deepEqual(save.appointment.displayDepartments,["finance","library"]);
 assert.deepEqual(f.rows.get(root+"memberships/staff").roles,["registrar"]);
 await assert.rejects(f.change({...f.fields,expectedRevision:1,displayDepartments:["clinic"]}),/valid display-operation/);
 await assert.rejects(f.change({...f.fields,expectedRevision:1,displayDepartments:["finance","finance"]}),/valid display-operation/);
 await assert.rejects(f.change({...f.fields,expectedRevision:1,displayDepartments:[]},{...f.ctx,uid:"staff"}),/access has changed/);
 const oldClient=await f.change({...f.fields,expectedRevision:1,positionTitle:"Service officer"});
 assert.deepEqual(oldClient.appointment.displayDepartments,["finance","library"]);
 const ended=await f.change({action:"end_staff_appointment",expectedRevision:2});
 assert.deepEqual(ended.appointment.displayDepartments,[]);
 assert.deepEqual(f.rows.get(path+"/revisions/1").displayDepartments,["finance","library"]);
 const reappointed=await f.change({...f.fields,expectedRevision:3});
 assert.deepEqual(reappointed.appointment.displayDepartments,[]);
});
