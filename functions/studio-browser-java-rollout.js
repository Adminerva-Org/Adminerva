"use strict";
const {getSchoolContext,TenantAccessError}=require("./tenant-access.js");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
// Existing instructor technical-evaluation identity; expand only by explicit product decision.
const CLASSROOM_INSTRUCTOR_UID="7GE8DNztS9fBCCP4hCibtVkK2Q72";
const {runCompiler}=require("./studio-compiler-relay.js");
const {checkId,rowKey}=require("./school-academics.js");
const active=(snap,id)=>snap?.exists&&snap.data().schoolId===id&&snap.data().status==="active";
async function assignedClasses(db,id,teacherUid){
 const base="schools/"+id+"/";
 let member=await db.doc(base+"memberships/"+teacherUid).get();
 // Account recovery can move the same school teacher to a new login.
 // Do not substitute another teacher or infer identity from email domains.
 if((!active(member,id)||!member.data().roles?.includes("teacher"))&&member.exists&&member.data().schoolId===id&&member.data().personId){
  const person=await db.doc(base+"people/"+checkId(member.data().personId,"Teacher person",128)).get();
  if(active(person,id)&&person.data().kind==="staff"&&typeof person.data().authUid==="string"&&person.data().authUid!==teacherUid&&Array.isArray(person.data().previousAuthUids)&&person.data().previousAuthUids.includes(teacherUid)){
   const replacement=await db.doc(base+"memberships/"+checkId(person.data().authUid,"Teacher account",128)).get();
   if(active(replacement,id)&&replacement.data().personId===member.data().personId&&replacement.data().roles?.includes("teacher")){teacherUid=person.data().authUid;member=replacement;}
  }
 }
 if(!active(member,id)||!member.data().roles?.includes("teacher"))return [];
 const grants=await db.collection(base+"staff_assignments").where("teacherUid","==",teacherUid).limit(101).get();
 if(grants.size>=101)fail("resource-exhausted","Too many teacher assignments.");
 const ids=[...new Set(grants.docs.filter(g=>active(g,id)&&g.data().teacherUid===teacherUid).map(g=>checkId(g.data().offeringId,"Offering",330)))];
 const offers=await Promise.all(ids.map(offeringId=>db.doc(base+"course_offerings/"+offeringId).get()));
 return offers.filter(o=>active(o,id)).map(o=>o.id);
}
async function eligibleForPilot(db,ctx,teacherUid,assessmentId){
 const denied=reason=>({enabled:false,reason});
 const base="schools/"+ctx.schoolId+"/";
 let ids=await assignedClasses(db,ctx.schoolId,teacherUid),ordinaryAssessment=false;
 if(!ids.length)return denied("class_scope_unavailable");
 if(assessmentId){
  const task=await db.doc(base+"assessments/"+assessmentId).get();
  if(!task.exists||task.data().schoolId!==ctx.schoolId||!ids.includes(task.data().offeringId))return denied("assignment_outside_class_scope");
  const data=task.data();
  if(data.manualOpenRequired===true||data.practicalExam===true||Number(data.manualSessionEpoch||0)>0)return denied("exam_runtime_restricted");
  if(data.personalizedTask?.enabled===true||data.assessmentMode==="personalized")return denied("personalized_runtime_restricted");
  if(data.published!==true||data.status!=="deployed"||["archived","cancelled"].includes(data.lifecycle)||data.submissionSource!=="studio")return denied("assignment_unavailable");
  ordinaryAssessment=true;ids=[data.offeringId];
 }
 if(ctx.uid===teacherUid&&ctx.roles.includes("teacher"))return {enabled:true,ordinaryAssessment};
 if(!ctx.roles.includes("student"))return denied("not_student");
 const member=await db.doc(base+"memberships/"+ctx.uid).get(),personId=member.data()?.personId;
 if(!active(member,ctx.schoolId)||!personId)return denied("student_identity_unavailable");
 const person=await db.doc(base+"people/"+checkId(personId,"Student person",128)).get();
 if(!active(person,ctx.schoolId)||person.data().kind!=="student"||person.data().authUid!==ctx.uid)return denied("student_identity_unavailable");
 // Match the canonical student-assignment list's query rather than assuming
 // every migrated enrollment already uses the generated document key.
 const enrollments=await db.collection(base+"enrollments").where("personId","==",personId).limit(101).get();
 if(enrollments.size>=101)return denied("enrollment_review_required");
 const enrolled=enrollments.docs.some(e=>active(e,ctx.schoolId)&&e.data().personId===personId&&ids.includes(e.data().offeringId));
 return enrolled?{enabled:true,ordinaryAssessment}:denied("outside_class_scope");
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
function createStudioBrowserJavaRollout({db,now=Date.now,teacherUid=CLASSROOM_INSTRUCTOR_UID,probe=payload=>runCompiler(payload,{signal:AbortSignal.timeout(6000)})}){
 return async request=>{
  const input=request.data||{};
  if(input.action==="read"||input.action==="health"){
   if(Object.keys(input).some(k=>!["action","schoolId","assessmentId"].includes(k)))fail("invalid-argument","Invalid request.");
   const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student","teacher"]});
   if(!["pilot","active"].includes(ctx.schoolState)||!ctx.roles.some(r=>["student","teacher"].includes(r)))return {schoolId:ctx.schoolId,enabled:false,reason:"school_scope_unavailable"};
   const assessmentId=input.assessmentId?checkId(input.assessmentId,"Assessment",128):null;
   const decision=await eligibleForPilot(db,ctx,teacherUid,assessmentId),enabled=decision.enabled;
   const result={schoolId:ctx.schoolId,enabled,allowGeneralAssessments:enabled,assessmentId,ordinaryAssessment:decision.ordinaryAssessment===true,reason:decision.reason||""};
   if(input.action==="health")return {...result,...(enabled?await checkJudge0({db,now,probe}):{state:"disabled"})};
   return result;
  }
  fail("invalid-argument","Classroom fallback is automatic; no activation action is required.");
 };
}
module.exports={createStudioBrowserJavaRollout};
