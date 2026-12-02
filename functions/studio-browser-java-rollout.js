"use strict";
const {platformAuthority,getSchoolContext,listVerifiedSchools,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
const refFor=(db,id)=>db.doc("system_private/browser_java_"+id);
const {runCompiler}=require("./studio-compiler-relay.js");
const {checkId,rowKey}=require("./school-academics.js");
const active=(snap,id)=>snap?.exists&&snap.data().schoolId===id&&snap.data().status==="active";
async function assignedClasses(db,id,teacherUid){
 const base="schools/"+id+"/",member=await db.doc(base+"memberships/"+teacherUid).get();
 if(!active(member,id)||!member.data().roles?.includes("teacher"))return [];
 const grants=await db.collection(base+"staff_assignments").where("teacherUid","==",teacherUid).limit(101).get();
 if(grants.size>=101)fail("resource-exhausted","Too many teacher assignments.");
 const ids=[...new Set(grants.docs.filter(g=>active(g,id)&&g.data().teacherUid===teacherUid).map(g=>checkId(g.data().offeringId,"Offering",330)))];
 const offers=await Promise.all(ids.map(offeringId=>db.doc(base+"course_offerings/"+offeringId).get()));
 return offers.filter(o=>active(o,id)).map(o=>o.id);
}
async function eligibleForPilot(db,ctx,row,assessmentId){
 if(row.enabled!==true||!row.teacherUid||!row.coverageConfirmed)return false;
 let ids=await assignedClasses(db,ctx.schoolId,row.teacherUid);
 const base="schools/"+ctx.schoolId+"/";
 if(assessmentId){const task=await db.doc(base+"assessments/"+assessmentId).get();if(!task.exists||task.data().schoolId!==ctx.schoolId||task.data().manualOpenRequired===true||task.data().practicalExam===true||!ids.includes(task.data().offeringId))return false;ids=[task.data().offeringId];}
 if(!ids.length)return false;
 if(ctx.uid===row.teacherUid)return ctx.roles.includes("teacher");
 if(!ctx.roles.includes("student"))return false;
 const member=await db.doc(base+"memberships/"+ctx.uid).get(),personId=member.data()?.personId;
 if(!active(member,ctx.schoolId)||!personId)return false;
 const person=await db.doc(base+"people/"+checkId(personId,"Student person",128)).get();
 if(!active(person,ctx.schoolId)||person.data().kind!=="student"||person.data().authUid!==ctx.uid)return false;
 const enrollments=await Promise.all(ids.map(id=>db.doc(base+"enrollments/"+rowKey(personId,id)).get()));
 return enrollments.some((e,i)=>active(e,ctx.schoolId)&&e.data().personId===personId&&e.data().offeringId===ids[i]);
}
const {randomUUID}=require("node:crypto");
const probePayload=Object.freeze({language_id:62,source_code:"public class Main { public static void main(String[] args) { System.out.println(42); } }",stdin:"",cpu_time_limit:5,wall_time_limit:10});
// Global upstream health, not school data. One bounded synthetic submission per cache interval.
async function checkJudge0({db,now,probe}){
 const ref=db.doc("system_private/studio_judge0_health"),lease=randomUUID(),at=now();
 const decision=await db.runTransaction(async tx=>{
  const row=(await tx.get(ref)).data()||{};
  if(["available","unavailable"].includes(row.state)&&Number(row.checkedAt)>at-60000)return {state:row.state,checkedAt:row.checkedAt};
  if(Number(row.leaseUntil)>at)return {state:"checking"};
  tx.set(ref,{state:"checking",lease,leaseUntil:at+15000});return {state:"probe"};
 });
 if(decision.state!=="probe")return decision;
 let state="unavailable";try{const result=await probe(probePayload);if(result?.status?.id===3&&String(result.stdout||"").trim()==="42")state="available";}catch{}
 const checkedAt=now();await db.runTransaction(async tx=>{const row=(await tx.get(ref)).data()||{};if(row.lease===lease)tx.set(ref,{state,checkedAt,leaseUntil:0});});
 return {state,checkedAt};
}
function createStudioBrowserJavaRollout({db,now=Date.now,probe=payload=>runCompiler(payload,{signal:AbortSignal.timeout(6000)})}){
 return async request=>{
  const input=request.data||{};
  if(input.action==="read"||input.action==="health"){
   if(Object.keys(input).some(k=>!["action","schoolId","assessmentId"].includes(k)))fail("invalid-argument","Invalid request.");
   const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student","teacher"]});
   if(ctx.platformOverride||!["pilot","active"].includes(ctx.schoolState)||!ctx.roles.some(r=>["student","teacher"].includes(r)))return {schoolId:ctx.schoolId,enabled:false};
   const row=(await refFor(db,ctx.schoolId).get()).data()||{};
   const enabled=await eligibleForPilot(db,ctx,row,input.assessmentId?checkId(input.assessmentId,"Assessment",128):null);
   if(input.action==="health")return {schoolId:ctx.schoolId,enabled,allowGeneralAssessments:row.allowGeneralAssessments===true,...(enabled?await checkJudge0({db,now,probe}):{state:"disabled"})};
   return {schoolId:ctx.schoolId,enabled,allowGeneralAssessments:row.allowGeneralAssessments===true};
  }
  const authority=await platformAuthority({db,request});
  if(!authority.platformAdmin)fail("permission-denied","Platform Administrator access required.");
  if(input.action==="list"&&Object.keys(input).length===1){
   const schools=(await listVerifiedSchools({db,request})).filter(s=>["active","pilot"].includes(s.schoolState));
   return {schools:await Promise.all(schools.map(async s=>{const row=(await refFor(db,s.schoolId).get()).data()||{};return {schoolId:s.schoolId,name:s.name,enabled:row.enabled===true&&Boolean(row.teacherUid)&&row.coverageConfirmed===true,teacherUid:row.teacherUid||"",allowGeneralAssessments:row.allowGeneralAssessments===true};}))};
  }
  if(input.action==="teachers"){
   const id=checkedSchoolId(input.schoolId),ctx=await getSchoolContext({db,request,schoolId:id});if(!ctx.platformOverride||!["active","pilot"].includes(ctx.schoolState))fail("permission-denied","Select an active school.");
   const snap=await db.collection("schools/"+id+"/memberships").where("roles","array-contains","teacher").limit(201).get();if(snap.size>=201)fail("resource-exhausted","Teacher list exceeds review limit.");return {teachers:snap.docs.filter(m=>active(m,id)).map(m=>({uid:m.id,name:String(m.data().displayName||m.id).slice(0,120)})).sort((a,b)=>a.name.localeCompare(b.name))};
  }
  if(input.action!=="set"||typeof input.enabled!=="boolean"||Object.keys(input).some(k=>!["action","schoolId","enabled","teacherUid","confirmed","allowGeneralAssessments"].includes(k)))fail("invalid-argument","Invalid rollout request.");
  const id=checkedSchoolId(input.schoolId),ctx=await getSchoolContext({db,request,schoolId:id});
  if(!ctx.platformOverride||!["active","pilot"].includes(ctx.schoolState))fail("failed-precondition","Select an active or pilot school.");
  const teacherUid=input.enabled?checkId(input.teacherUid,"Teacher",128):null;
  if(input.enabled&&(input.confirmed!==true||!(await assignedClasses(db,id,teacherUid)).length))fail("failed-precondition","Confirm individual educational use and select an active teacher with assigned classes.");
  const ref=refFor(db,id);
  await db.runTransaction(async tx=>{const prior=(await tx.get(ref)).data()||{};tx.set(ref,{schoolId:id,enabled:input.enabled,allowGeneralAssessments:input.enabled&&input.allowGeneralAssessments===true,teacherUid:input.enabled?teacherUid:prior.teacherUid||"",coverageConfirmed:input.enabled&&input.confirmed===true,scope:"assigned_classes",updatedBy:authority.uid,updatedAt:now(),revision:Number(prior.revision||0)+1});});
  return {schoolId:id,enabled:input.enabled};
 };
}
module.exports={createStudioBrowserJavaRollout};
