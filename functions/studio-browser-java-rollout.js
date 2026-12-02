"use strict";
const {platformAuthority,getSchoolContext,listVerifiedSchools,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
const refFor=(db,id)=>db.doc("system_private/browser_java_"+id);
function createStudioBrowserJavaRollout({db,now=Date.now}){
 return async request=>{
  const input=request.data||{};
  if(input.action==="read"){
   if(Object.keys(input).some(k=>!["action","schoolId"].includes(k)))fail("invalid-argument","Invalid request.");
   const ctx=await getSchoolContext({db,request,schoolId:input.schoolId,roles:["student","teacher"]});
   if(ctx.platformOverride||!["pilot","active"].includes(ctx.schoolState)||!ctx.roles.some(r=>["student","teacher"].includes(r)))return {schoolId:ctx.schoolId,enabled:false};
   const row=(await refFor(db,ctx.schoolId).get()).data()||{};
   return {schoolId:ctx.schoolId,enabled:row.enabled===true&&typeof row.confirmationReference==="string"&&row.confirmationReference.length>0,allowGeneralAssessments:row.allowGeneralAssessments===true};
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
