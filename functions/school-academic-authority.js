"use strict";
/** Explicit academic approval assignments subordinate to the canonical
 * staff appointment. Neither job titles nor membership roles imply them.
 * No grade mutation or approval chain activation in this module. */
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError}=require("./tenant-access.js");
const {refFor}=require("./staff-appointments.js");
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const kinds=new Set(["sac","shs_coordinator","principal"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const own=(row,schoolId)=>row?.schoolId===schoolId;
const ref=(db,schoolId,personId)=>refFor(db,schoolId,personId).collection("academic_approval_authority").doc("current");
function normalizeAssignments(input){
 if(!Array.isArray(input)||input.length>100)deny("invalid-argument","Review up to 100 scoped academic approval assignments.");
 const keys=new Set();
 return input.map(entry=>{
  const kind=entry?.kind,scopeId=entry?.scopeId;
  if(!kinds.has(kind)||(kind==="principal"?scopeId!==null:!validId(scopeId)))deny("invalid-argument","Select an explicit subject, program or school-wide principal scope.");
  const {effectiveFrom,effectiveUntil}=entry;
  if(!Number.isSafeInteger(effectiveFrom)||!Number.isSafeInteger(effectiveUntil)||effectiveFrom<0||effectiveUntil<=effectiveFrom||effectiveUntil>253402300799999)deny("invalid-argument","Choose an explicit valid effective date range.");
  const key=JSON.stringify([kind,scopeId]);if(keys.has(key))deny("invalid-argument","Duplicate academic approval scope.");keys.add(key);
  return {kind,scopeId,effectiveFrom,effectiveUntil};
 }).sort((a,b)=>a.kind.localeCompare(b.kind)||String(a.scopeId).localeCompare(String(b.scopeId)));
}
function eligibleAssignment(appointment,entry){
 return appointment?.status==="active"&&Number.isSafeInteger(appointment.revision)&&appointment.revision>0&&
  (entry.kind==="principal"?appointment.managementLevel==="executive":["middle","executive"].includes(appointment.managementLevel));
}
function stored(row,schoolId,personId){
 if(!row)return {revision:0,appointmentRevision:null,assignments:[]};
 if(!own(row,schoolId)||row.personId!==personId||!Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.appointmentRevision)||row.appointmentRevision<1)deny("data-loss","Academic approval assignment ownership or revision is inconsistent.");
 return {revision:row.revision,appointmentRevision:row.appointmentRevision,assignments:normalizeAssignments(row.assignments)};
}
function activeAssignment({schoolId,uid,member,person,appointment,authority,kind,scopeId,now=Date.now()}){
 if(!own(member,schoolId)||member.status!=="active"||!Array.isArray(member.roles)||!member.roles.some(role=>["teacher","registrar","school_admin"].includes(role))||!validId(member.personId)||
    !own(person,schoolId)||person.kind!=="staff"||person.status!=="active"||person.authUid!==uid||
    !own(appointment,schoolId)||appointment.personId!==member.personId||
    !own(authority,schoolId)||authority.personId!==member.personId||authority.appointmentRevision!==appointment.revision||
    !Number.isSafeInteger(authority.revision)||authority.revision<1)return null;
 const entries=normalizeAssignments(authority.assignments);
 const match=entries.find(row=>row.kind===kind&&row.scopeId===scopeId&&row.effectiveFrom<=now&&now<row.effectiveUntil&&eligibleAssignment(appointment,row));
 return match?{personId:member.personId,appointmentRevision:appointment.revision,authorityRevision:authority.revision,...match}:null;
}
async function requireAcademicAuthority({db,tx,ctx,kind,scopeId,now=Date.now()}){
 if(ctx.platformOverride)deny("permission-denied","Academic approval requires actual school authority.");
 const root="schools/"+ctx.schoolId+"/",read=target=>tx.get(target);
 const [school,memberDoc]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid))]);
 const member=memberDoc.data();if(!["active","pilot"].includes(school.data()?.state)||!validId(member?.personId)||!own(member,ctx.schoolId))deny("permission-denied","Academic approval authority is unavailable.");
 const [personDoc,appointmentDoc,authorityDoc]=await Promise.all([read(db.doc(root+"people/"+member.personId)),read(refFor(db,ctx.schoolId,member.personId)),read(ref(db,ctx.schoolId,member.personId))]);
 const result=activeAssignment({schoolId:ctx.schoolId,uid:ctx.uid,member,person:personDoc.data(),appointment:appointmentDoc.data(),authority:authorityDoc.data(),kind,scopeId,now});
 if(!result)deny("permission-denied","No current appointment grants this exact academic approval scope.");
 if(kind!=="principal"){const catalog=(await read(db.doc(root+(kind==="sac"?"subjects/":"academic_programs/")+scopeId))).data();if(!own(catalog,ctx.schoolId)||catalog.status!=="active")deny("permission-denied","Approval scope is no longer active in this school.");}
 return result;
}
async function readAcademicAuthority({db,schoolId,personId}){
 const [a,b]=await Promise.all([refFor(db,schoolId,personId).get(),ref(db,schoolId,personId).get()]);
 const appointment=a.data(),policy=stored(b.data(),schoolId,personId);
 const current=own(appointment,schoolId)&&appointment.personId===personId&&appointment.status==="active"&&appointment.revision===policy.appointmentRevision;
 return {...policy,current:Boolean(current)};
}
async function changeAcademicAuthority({db,ctx,personId,input,now=Date.now(),stamp=()=>FieldValue.serverTimestamp()}){
 if(ctx.platformOverride||!ctx.roles?.includes("school_admin"))deny("permission-denied","An actual School Administrator must manage academic approval assignments.");
 if(!validId(personId)||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||!Number.isSafeInteger(input.expectedAppointmentRevision)||input.expectedAppointmentRevision<1||input.confirmReviewed!==true)deny("invalid-argument","Review the staff appointment and current approval assignments.");
 const reason=typeof input.reason==="string"?input.reason.trim():"";
 if(reason.length<8||reason.length>500)deny("invalid-argument","Document the institutional reason for the authority change.");
 const assignments=normalizeAssignments(input.assignments),root="schools/"+ctx.schoolId+"/",authorityRef=ref(db,ctx.schoolId,personId);
 return db.runTransaction(async tx=>{
  const read=target=>tx.get(target);
  const [school,adminDoc,personDoc,appointmentDoc,priorDoc]=await Promise.all([read(db.doc("platform_schools/"+ctx.schoolId)),read(db.doc(root+"memberships/"+ctx.uid)),read(db.doc(root+"people/"+personId)),read(refFor(db,ctx.schoolId,personId)),read(authorityRef)]);
  const admin=adminDoc.data(),person=personDoc.data(),appointment=appointmentDoc.data(),prior=stored(priorDoc.data(),ctx.schoolId,personId);
  if(!["active","pilot"].includes(school.data()?.state)||!own(admin,ctx.schoolId)||admin.status!=="active"||!admin.roles?.includes("school_admin"))deny("permission-denied","School Administrator access changed.");
  if(!own(person,ctx.schoolId)||person.kind!=="staff"||person.status!=="active"||!validId(person.authUid)||!own(appointment,ctx.schoolId)||appointment.personId!==personId||appointment.status!=="active"||appointment.revision!==input.expectedAppointmentRevision)deny("failed-precondition","Select a current active linked staff appointment.");
  if(person.authUid===ctx.uid||admin.personId===personId)deny("permission-denied","A staff member cannot grant their own academic approval authority.");
  if(prior.revision!==input.expectedRevision)deny("failed-precondition","Academic approval assignments changed. Refresh before saving.");
  const member=(await read(db.doc(root+"memberships/"+person.authUid))).data();
  if(!own(member,ctx.schoolId)||member.personId!==personId||member.status!=="active"||!member.roles?.some(role=>["teacher","registrar","school_admin"].includes(role)))deny("failed-precondition","The staff member needs an active linked school staff membership.");
  if(assignments.some(entry=>!eligibleAssignment(appointment,entry)))deny("failed-precondition","Review the staff management appointment before assigning these authorities.");
  const scoped=assignments.filter(entry=>entry.scopeId!==null);
  const catalogs=await Promise.all(scoped.map(entry=>read(db.doc(root+(entry.kind==="sac"?"subjects/":"academic_programs/")+entry.scopeId))));
  if(catalogs.some(doc=>!own(doc.data(),ctx.schoolId)||doc.data().status!=="active"))deny("failed-precondition","An approval subject or program is unavailable in this school.");
  const revision=prior.revision+1,updatedAt=stamp(),next={schoolId:ctx.schoolId,personId,appointmentRevision:appointment.revision,revision,assignments,updatedByUid:ctx.uid,updatedAt,reason};
  tx.set(authorityRef,next);
  tx.create(authorityRef.collection("revisions").doc(String(revision)),next);
  return {schoolId:ctx.schoolId,personId,authority:{revision,appointmentRevision:appointment.revision,assignments,current:true}};
 });
}
module.exports={normalizeAssignments,activeAssignment,requireAcademicAuthority,readAcademicAuthority,changeAcademicAuthority};
