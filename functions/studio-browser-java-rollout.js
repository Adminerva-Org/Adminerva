"use strict";
const {platformAuthority,getSchoolContext,listVerifiedSchools,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
const refFor=(db,id)=>db.doc("system_private/browser_java_"+id);
const {runCompiler}=require("./studio-compiler-relay.js");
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
   if(Object.keys(input).some(k=>!["action","schoolId"].includes(k)))fail("invalid-argument","Invalid request.");
   const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student","teacher"]});
   if(ctx.platformOverride||!["pilot","active"].includes(ctx.schoolState)||!ctx.roles.some(r=>["student","teacher"].includes(r)))return {schoolId:ctx.schoolId,enabled:false};
   const row=(await refFor(db,ctx.schoolId).get()).data()||{};
   const enabled=row.enabled===true&&typeof row.confirmationReference==="string"&&row.confirmationReference.length>0;
   if(input.action==="health")return {schoolId:ctx.schoolId,enabled,allowGeneralAssessments:row.allowGeneralAssessments===true,...(enabled?await checkJudge0({db,now,probe}):{state:"disabled"})};
   return {schoolId:ctx.schoolId,enabled,allowGeneralAssessments:row.allowGeneralAssessments===true};
  }
  const authority=await platformAuthority({db,request});
  if(!authority.platformAdmin)fail("permission-denied","Platform Administrator access required.");
  if(input.action==="list"&&Object.keys(input).length===1){
   const schools=(await listVerifiedSchools({db,request})).filter(s=>["active","pilot"].includes(s.schoolState));
   return {schools:await Promise.all(schools.map(async s=>{const row=(await refFor(db,s.schoolId).get()).data()||{};return {schoolId:s.schoolId,name:s.name,enabled:row.enabled===true,allowGeneralAssessments:row.allowGeneralAssessments===true,confirmationReference:row.confirmationReference||""};}))};
  }
  if(input.action!=="set"||typeof input.enabled!=="boolean"||Object.keys(input).some(k=>!["action","schoolId","enabled","confirmationReference","confirmed","allowGeneralAssessments"].includes(k)))fail("invalid-argument","Invalid rollout request.");
  const id=checkedSchoolId(input.schoolId),ctx=await getSchoolContext({db,request,schoolId:id});
  if(!ctx.platformOverride||!["active","pilot"].includes(ctx.schoolState))fail("failed-precondition","Select an active or pilot school.");
  const reference=typeof input.confirmationReference==="string"?input.confirmationReference.trim():"";
  if(input.enabled&&(input.confirmed!==true||!reference||reference.length>300))fail("failed-precondition","Confirm applicable license coverage and enter a reference before enabling.");
  const ref=refFor(db,id);
  await db.runTransaction(async tx=>{const prior=(await tx.get(ref)).data()||{};tx.set(ref,{schoolId:id,enabled:input.enabled,allowGeneralAssessments:input.enabled&&input.allowGeneralAssessments===true,confirmationReference:input.enabled?reference:prior.confirmationReference||"",updatedBy:authority.uid,updatedAt:now(),revision:Number(prior.revision||0)+1});});
  return {schoolId:id,enabled:input.enabled};
 };
}
module.exports={createStudioBrowserJavaRollout};
