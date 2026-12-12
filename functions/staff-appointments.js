"use strict";
/** Canonical school staff appointment, distinct from login membership and teaching assignments.
 * Classification is an institutional relationship, not an access-role grant. */
const {TenantAccessError}=require("./tenant-access.js");
const {FieldValue}=require("firebase-admin/firestore");
const TYPES=new Set(["faculty","non_teaching","both"]);
const LEVELS=new Set(["none","middle","executive"]);
// Explicit capability assignment; not inferred from classification or position title.
const DISPLAY_DEPARTMENTS=Object.freeze(["faculty","registrar","finance","canteen","library","school_store"]);
function validDisplayDepartments(value){
  return Array.isArray(value)&&value.length<=DISPLAY_DEPARTMENTS.length&&new Set(value).size===value.length&&value.every(key=>DISPLAY_DEPARTMENTS.includes(key));
}
function displayDepartments(row){
  return row?.status==="active"&&validDisplayDepartments(row.displayDepartments)?[...row.displayDepartments]:[];
}
async function authorizedDisplayDepartments({db,tx,schoolId,uid,membership}){
  const personId=membership?.personId;
  if(membership?.schoolId!==schoolId||membership.status!=="active"||typeof personId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(personId))return [];
  const person=(await tx.get(db.doc("schools/"+schoolId+"/people/"+personId))).data();
  if(person?.schoolId!==schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==uid)return [];
  const appointment=(await tx.get(refFor(db,schoolId,personId))).data();
  if(!matches(appointment,schoolId,personId)||!TYPES.has(appointment.classification)||!LEVELS.has(appointment.managementLevel)||!Number.isSafeInteger(appointment.revision)||appointment.revision<1)return [];
  return displayDepartments(appointment);
}
function fail(code,message){throw new TenantAccessError(code,message);}
function refFor(db,schoolId,personId){return db.doc("schools/"+schoolId+"/staff_appointments/"+personId);}
function matches(row,schoolId,personId){return row?.schoolId===schoolId&&row?.personId===personId;}
function appointmentProjection(row){
  return row?{classification:row.classification,managementLevel:row.managementLevel,positionTitle:row.positionTitle||"",status:row.status,revision:row.revision,displayDepartments:displayDepartments(row)}:null;
}
async function readStaffAppointment({db,schoolId,personId}){
  const row=(await refFor(db,schoolId,personId).get()).data();
  if(row&&!matches(row,schoolId,personId))fail("failed-precondition","Staff appointment scope could not be verified.");
  return appointmentProjection(row);
}
async function audienceRoles({db,tx,schoolId,uid,membership,roles}){
  // Keep login role audiences separate. Never derive management from role names.
  const out=[...roles],personId=membership?.personId;
  if(typeof personId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(personId))return out;
  const person=(await tx.get(db.doc("schools/"+schoolId+"/people/"+personId))).data();
  if(!person||person.schoolId!==schoolId||person.kind!=="staff"||person.status!=="active"||person.authUid!==uid)return out;
  const row=(await tx.get(refFor(db,schoolId,personId))).data();
  if(!row){
    // Transitional faculty inclusion only for a verified linked teacher membership.
    if(roles.includes("teacher"))out.push("faculty");
    return out;
  }
  if(!matches(row,schoolId,personId)||row.status!=="active"||!TYPES.has(row.classification)||!LEVELS.has(row.managementLevel))return out;
  if(["faculty","both"].includes(row.classification))out.push("faculty");
  if(["non_teaching","both"].includes(row.classification))out.push("non_teaching");
  if(row.managementLevel==="middle")out.push("middle_management");
  return [...new Set(out)];
}
async function changeStaffAppointment({db,ctx,personId,input,stamp=()=>FieldValue.serverTimestamp()}){
  if(ctx.platformOverride)fail("permission-denied","An actual School Administrator must manage staff appointments.");
  const action=input.action,ending=action==="end_staff_appointment";
  if(!["save_staff_appointment","end_staff_appointment"].includes(action))fail("invalid-argument","Invalid appointment action.");
  const expected=input.expectedRevision;
  if(!Number.isSafeInteger(expected)||expected<0)fail("invalid-argument","Refresh the staff appointment before saving.");
  let fields;
  if(!ending){
    if(!TYPES.has(input.classification)||!LEVELS.has(input.managementLevel))fail("invalid-argument","Choose an employment classification and management level.");
    if(typeof input.positionTitle!=="string"||input.positionTitle.trim().length>140)fail("invalid-argument","Position title is too long.");
    if(input.managementLevel!=="none"&&!input.positionTitle.trim())fail("invalid-argument","Enter the officially designated management position.");
    if(input.displayDepartments!==undefined&&!validDisplayDepartments(input.displayDepartments))fail("invalid-argument","Choose valid display-operation departments.");
    fields={classification:input.classification,managementLevel:input.managementLevel,positionTitle:input.positionTitle.trim()};
  }
  const root="schools/"+ctx.schoolId+"/",ref=refFor(db,ctx.schoolId,personId);
  return db.runTransaction(async tx=>{
    const [school,admin,person,snapshot]=await Promise.all([
      tx.get(db.doc("platform_schools/"+ctx.schoolId)),tx.get(db.doc(root+"memberships/"+ctx.uid)),
      tx.get(db.doc(root+"people/"+personId)),tx.get(ref)
    ]);
    const member=admin.data(),p=person.data(),row=snapshot.data();
    if(!["active","pilot"].includes(school.data()?.state)||member?.schoolId!==ctx.schoolId||member.status!=="active"||!Array.isArray(member.roles)||!member.roles.includes("school_admin"))
      fail("permission-denied","School Administrator access has changed.");
    if(!p||p.schoolId!==ctx.schoolId||p.kind!=="staff"||p.status!=="active")fail("failed-precondition","Select an active staff person in this school.");
    if(row&&!matches(row,ctx.schoolId,personId))fail("failed-precondition","Staff appointment scope could not be verified.");
    if((row?.revision||0)!==expected)fail("failed-precondition","The staff appointment changed. Refresh before saving.");
    if(ending&&row?.status!=="active")fail("failed-precondition","There is no active staff appointment to end.");
    const departments=ending?[]:input.displayDepartments===undefined?displayDepartments(row):DISPLAY_DEPARTMENTS.filter(key=>input.displayDepartments.includes(key));
    if(!ending&&row?.status==="active"&&Object.keys(fields).every(key=>row[key]===fields[key])&&JSON.stringify(departments)===JSON.stringify(displayDepartments(row)))return {personId,appointment:appointmentProjection(row)};
    const next={schoolId:ctx.schoolId,personId,...(ending?{classification:row.classification,managementLevel:row.managementLevel,positionTitle:row.positionTitle||""}:fields),
      displayDepartments:departments,status:ending?"ended":"active",revision:expected+1,updatedAt:stamp(),updatedBy:ctx.uid,
      createdAt:row?.createdAt||stamp(),createdBy:row?.createdBy||ctx.uid};
    if(ending){next.endedAt=stamp();next.endedBy=ctx.uid;}
    tx.create(ref.collection("revisions").doc(String(next.revision)),{...next,action,actorUid:ctx.uid});
    if(snapshot.exists)tx.set(ref,next);else tx.create(ref,next);
    return {personId,appointment:appointmentProjection(next)};
  });
}
module.exports={readStaffAppointment,changeStaffAppointment,audienceRoles,refFor,authorizedDisplayDepartments};
