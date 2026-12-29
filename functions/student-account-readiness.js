"use strict";
const {enabledRosterActivation,hasEligibleRegistration}=require("./school-roster-activation.js");
const validId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
// School access is not proof of an enabled Firebase login or a configured password.
function studentAccountReadiness({schoolId,personId,person,membership,registrations,canonical,rosterActivationEnabled}){
 if(!person||person.schoolId!==schoolId||person.kind!=="student")return "identity_review";
 if(person.status!=="active")return "person_inactive";
 if(person.authUid){
  if(!validId(person.authUid)||!membership||membership.schoolId!==schoolId||membership.personId!==personId||
    !Array.isArray(membership.roles)||!membership.roles.includes("student"))return "identity_review";
  return membership.status==="active"?"school_access_active":"school_access_inactive";
 }
 if(!canonical)return "compatibility_identity_review";
 if(!Array.isArray(registrations))return "unavailable";
 const active=registrations.filter(row=>row.schoolId===schoolId&&row.personId===personId&&row.status==="active");
 if(!active.length)return "registration_required";
 const eligible=hasEligibleRegistration(active,schoolId,personId);
 if(!eligible){
  if(active.every(row=>row.accountResponsibility==="guardian"&&row.studentEmailRequired===false))return "guardian_managed";
  return "registration_review";
 }
 if(person.accountResponsibility==="guardian"||active.some(row=>row.accountResponsibility!=="student"||row.studentEmailRequired!==true))return "registration_review";
 if(!rosterActivationEnabled)return "activation_not_enabled";
 return person.activationEmailHash?"verified_email_activation_pending":"email_review_required";
}
async function readAccountReadiness({db,schoolId,school,personIds,registrations,canonical}){
 const ids=[...new Set(personIds)],result=new Map(ids.map(id=>[id,"unavailable"])),root="schools/"+schoolId+"/";
 const valid=ids.filter(validId),people=new Map(),members=new Map(),byPerson=new Map();
 for(const row of registrations||[]){
  const group=byPerson.get(row.personId)||[];group.push(row);byPerson.set(row.personId,group);
 }
 async function readMany(collection,ids,fields,target){
  for(let i=0;i<ids.length;i+=50){
   const batch=ids.slice(i,i+50);
   try{
    const docs=await db.getAll(...batch.map(id=>db.doc(root+collection+"/"+id)),{fieldMask:fields});
    for(const doc of docs)target.set(doc.id,doc.exists?doc.data():null);
   }catch{/* Failed batches stay unknown. */}
  }
 }
 await readMany("people",valid,["schoolId","kind","status","authUid","activationEmailHash","accountResponsibility"],people);
 const uids=[...new Set([...people.values()].map(row=>row?.authUid).filter(validId))];
 await readMany("memberships",uids,["schoolId","personId","roles","status"],members);
 for(const id of ids){
  if(!validId(id)){result.set(id,"identity_review");continue;}
  if(!people.has(id))continue;
  const person=people.get(id);
  if(validId(person?.authUid)&&!members.has(person.authUid))continue;
  result.set(id,studentAccountReadiness({schoolId,personId:id,person,membership:members.get(person?.authUid),
   registrations:Array.isArray(registrations)?byPerson.get(id)||[]:null,canonical,
   rosterActivationEnabled:enabledRosterActivation(schoolId,school)}));
 }
 return result;
}
module.exports={studentAccountReadiness,readAccountReadiness};
