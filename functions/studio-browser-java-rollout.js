"use strict";
const {getSchoolContext,listVerifiedSchools,TenantAccessError}=require("./tenant-access.js");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
const {runCompiler}=require("./studio-compiler-relay.js");
const {checkId}=require("./school-academics.js");
// Temporary classroom deployment scope, not a school-wide entitlement.
// These are the four reviewed sections from the existing SHS pilot.
const CLASSROOM_SCOPE=Object.freeze({"mcs-manila":Object.freeze({
 "shs-g11-techpro-ict-st-isidore-of-seville":["computer-programming-1","computer-programming-2"],
 "shs-g11-techpro-ict-st-carlo-acutis":["computer-programming-1","computer-programming-2"],
 "shs-g12-tvl-ict-st-philip-the-apostle":["computer-programming-3","computer-programming-4"],
 "shs-g12-tvl-ict-st-anselm-of-canterbury":["computer-programming-3","computer-programming-4"]
})});
const active=(snap,id)=>snap?.exists&&snap.data().schoolId===id&&snap.data().status==="active";
async function eligibleForClassroom(db,ctx,scope,assessmentId){
 const denied=reason=>({enabled:false,reason});
 const sections=Object.hasOwn(scope,ctx.schoolId)?scope[ctx.schoolId]:null;
 if(!sections)return denied("outside_class_scope");
 const base="schools/"+ctx.schoolId+"/",member=await db.doc(base+"memberships/"+ctx.uid).get();
 if(!active(member,ctx.schoolId))return denied("student_identity_unavailable");
 const roles=member.data().roles||[];
 let ids=[],ordinaryAssessment=false;
 if(roles.includes("student")){
  const personId=member.data().personId;
  if(!personId)return denied("student_identity_unavailable");
  const person=await db.doc(base+"people/"+checkId(personId,"Student person",128)).get();
  if(!person.exists||person.data().schoolId!==ctx.schoolId||person.data().kind!=="student"||person.data().authUid!==ctx.uid||["inactive","archived","suspended","disabled"].includes(person.data().status))return denied("student_identity_unavailable");
  // Exactly the same authenticated student identity and active enrollment path as My Assessments.
  const enrollments=await db.collection(base+"enrollments").where("personId","==",personId).limit(101).get();
  if(enrollments.size>=101)return denied("enrollment_review_required");
  ids=enrollments.docs.filter(e=>active(e,ctx.schoolId)&&e.data().personId===personId).map(e=>e.data().offeringId);
 }else if(roles.includes("teacher")){
  const grants=await db.collection(base+"staff_assignments").where("teacherUid","==",ctx.uid).limit(101).get();
  if(grants.size>=101)return denied("class_scope_unavailable");
  ids=grants.docs.filter(g=>active(g,ctx.schoolId)&&g.data().teacherUid===ctx.uid).map(g=>g.data().offeringId);
 }else return denied("outside_class_scope");
 if(assessmentId){
  const task=await db.doc(base+"assessments/"+assessmentId).get();
  if(!task.exists||task.data().schoolId!==ctx.schoolId||!ids.includes(task.data().offeringId))return denied("assignment_outside_class_scope");
  const data=task.data();
  if(data.manualOpenRequired===true||data.practicalExam===true||Number(data.manualSessionEpoch||0)>0)return denied("exam_runtime_restricted");
  if(data.personalizedTask?.enabled===true||data.assessmentMode==="personalized")return denied("personalized_runtime_restricted");
  if(data.published!==true||data.status!=="deployed"||["archived","cancelled"].includes(data.lifecycle)||data.submissionSource!=="studio")return denied("assignment_unavailable");
  ordinaryAssessment=true;ids=[data.offeringId];
 }
 const offers=await Promise.all([...new Set(ids)].map(id=>db.doc(base+"course_offerings/"+checkId(id,"Offering",330)).get()));
 const eligible=offers.some(o=>active(o,ctx.schoolId)&&Object.hasOwn(sections,o.data().sectionId)&&sections[o.data().sectionId].includes(o.data().subjectId));
 return eligible?{enabled:true,ordinaryAssessment}:denied("outside_class_scope");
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
function createStudioBrowserJavaRollout({db,now=Date.now,scope=CLASSROOM_SCOPE,probe=payload=>runCompiler(payload,{signal:AbortSignal.timeout(6000)})}){
 return async request=>{
  const input=request.data||{};
  if(input.action==="read"||input.action==="health"){
   if(Object.keys(input).some(k=>!["action","schoolId","assessmentId"].includes(k)))fail("invalid-argument","Invalid request.");
   let schoolId=input.schoolId;
   if(!schoolId){const schools=(await listVerifiedSchools({db,request})).filter(s=>!s.platformOverride&&["pilot","active"].includes(s.schoolState)&&s.roles.some(r=>["student","teacher"].includes(r)));if(schools.length!==1)return {enabled:false,reason:"school_scope_unavailable"};schoolId=schools[0].schoolId;}
   const ctx=await getSchoolContext({db,request,schoolId,roles:["student","teacher"]});
   if(!["pilot","active"].includes(ctx.schoolState)||!ctx.roles.some(r=>["student","teacher"].includes(r)))return {schoolId:ctx.schoolId,enabled:false,reason:"school_scope_unavailable"};
   const assessmentId=input.assessmentId?checkId(input.assessmentId,"Assessment",128):null;
   const decision=await eligibleForClassroom(db,ctx,scope,assessmentId),enabled=decision.enabled;
   const result={schoolId:ctx.schoolId,enabled,allowGeneralAssessments:enabled,assessmentId,ordinaryAssessment:decision.ordinaryAssessment===true,reason:decision.reason||""};
   if(input.action==="health"){if(!enabled)return {...result,state:"disabled"};try{return {...result,...await checkJudge0({db,now,probe})};}catch{return {...result,state:"unknown"};}}
   return result;
  }
  fail("invalid-argument","Classroom fallback is automatic; no activation action is required.");
 };
}
module.exports={createStudioBrowserJavaRollout};
