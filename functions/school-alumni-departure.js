"use strict";
const {createHash}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError,schoolEnrollmentMode}=require("./tenant-access.js");
const ACTIONS=new Set(["preview_alumni_departure","confirm_alumni_departure"]);
const valid=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const rev=row=>Number.isSafeInteger(row?.revision)&&row.revision>0?row.revision:1;
const studentOnly=row=>Array.isArray(row?.roles)&&row.roles.length===1&&row.roles[0]==="student";
function deny(code,message){throw new TenantAccessError(code,message);}
function departureBlockers({schoolId,personId,person,graduation,member,index,registrations,enrollments,applications,designation,platform,uidMatches}){
 const reasons=[];
 if(graduation?.state!=="recorded")reasons.push("An exact audited graduation record is required.");
 if(!person||person.schoolId!==schoolId||person.kind!=="student"||!["active","archived"].includes(person.status)||!valid(person.authUid))reasons.push("A linked canonical student identity is required.");
 if(person?.testAccount===true||person?.source==="platform_test_student"||designation?.kind==="student"||platform?.status==="active")reasons.push("Test or platform identities require separate access management.");
 if(!member||member.schoolId!==schoolId||member.personId!==personId||member.status!=="active"||!studentOnly(member)||member.testStudentAccess===true)reasons.push("Only an active student-only school membership can be retired here.");
 if(!index||index.schoolId!==schoolId||index.status!=="active"||!studentOnly(index)||rev(index)!==rev(member))reasons.push("School access index requires reconciliation.");
 if(!Array.isArray(uidMatches)||uidMatches.length!==1||uidMatches[0]!==personId)reasons.push("The linked login has ambiguous school-person ownership.");
 const scope=rows=>Array.isArray(rows)&&rows.every(row=>row.schoolId===schoolId&&row.personId===personId);
 if(!scope(registrations)||registrations.some(row=>row.status!=="ended"&&row.status!=="cancelled"))reasons.push("Current or unresolved official registration exists.");
 if(!scope(enrollments)||enrollments.some(row=>row.status!=="ended"&&row.status!=="cancelled"))reasons.push("Current or unresolved class enrollment exists, including selective classes.");
 if(!scope(applications)||applications.some(row=>!["enrolled","rejected","withdrawn"].includes(row.status)))reasons.push("A current or unresolved admission application exists.");
 return reasons;
}
function eligibleAlumniReturn({schoolId,personId,person,member,registrations}){
 return Boolean(person?.schoolId===schoolId&&person.kind==="student"&&person.status==="active"&&person.testAccount!==true&&person.source!=="platform_test_student"&&
 member?.schoolId===schoolId&&member.personId===personId&&member.status==="suspended"&&studentOnly(member)&&member.testStudentAccess!==true&&
 Array.isArray(registrations)&&registrations.length>0&&registrations.every(row=>row.schoolId===schoolId&&row.personId===personId&&row.status==="active")&&
 person.accountResponsibility!=="guardian"&&registrations.some(row=>row.accountResponsibility==="student"&&row.studentEmailRequired===true));
}
async function alumniDepartureAction({db,ctx,input,reviewGraduation}){
 if(ctx.platformOverride||!ctx.roles.includes("school_admin"))deny("permission-denied","An actual School Administrator must review and retire student access.");
 const schoolId=ctx.schoolId,personId=input.personId,registrationId=input.registrationId;
 if(!valid(personId)||!valid(registrationId))deny("invalid-argument","Choose the exact graduation registration.");
 const root="schools/"+schoolId+"/",schoolRef=db.doc("platform_schools/"+schoolId),adminRef=db.doc(root+"memberships/"+ctx.uid);
 const personRef=db.doc(root+"people/"+personId),regRef=db.doc(root+"student_registrations/"+registrationId),apply=input.action==="confirm_alumni_departure";
 const reason=typeof input.reason==="string"?input.reason.trim():"";
 if(apply&&(reason.length<12||reason.length>500||input.confirmSchoolDeparture!==true))deny("invalid-argument","Confirm actual school departure and record an institutional reason.");
 return db.runTransaction(async tx=>{
   const read=ref=>tx.get(ref);
   const [school,admin,person,reg,regs,enrs,apps,audits]=await Promise.all([
    read(schoolRef),read(adminRef),read(personRef),read(regRef),
    read(db.collection(root+"student_registrations").where("personId","==",personId).limit(501)),
    read(db.collection(root+"enrollments").where("personId","==",personId).limit(501)),
    read(db.collection(root+"enrollment_applications").where("personId","==",personId).limit(101)),
    read(db.collection(root+"directory_audit").where("registrationId","==",registrationId).limit(101))
   ]);
   if(!school.exists||!["active","pilot"].includes(school.data().state)||schoolEnrollmentMode(school.data())!=="canonical"||!admin.exists||admin.data().schoolId!==schoolId||admin.data().status!=="active"||!admin.data().roles?.includes("school_admin"))deny("permission-denied","Active canonical school administration authority is required.");
   if(!person.exists||person.data().schoolId!==schoolId||!reg.exists||reg.data().schoolId!==schoolId||reg.data().personId!==personId)deny("not-found","The graduation registration was not found in this school.");
   if(regs.size===501||enrs.size===501||apps.size===101||audits.size===101)deny("resource-exhausted","Complete historical reconciliation is required before departure review.");
   const p=person.data(),row=reg.data(),uid=p.authUid;
   const registrationRows=regs.docs.map(d=>d.data()),enrollmentRows=enrs.docs.map(d=>d.data()),applicationRows=apps.docs.map(d=>d.data());
   let member=null,index=null,designation=null,platform=null,uidMatches=[],memberRef=null,indexRef=null;
   if(valid(uid)){
     memberRef=db.doc(root+"memberships/"+uid);indexRef=db.doc("platform_users/"+uid+"/memberships/"+schoolId);
     const [m,i,d,pa,matches]=await Promise.all([read(memberRef),read(indexRef),read(db.doc("platform_test_accounts/"+uid)),read(db.doc("platform_admins/"+uid)),read(db.collection(root+"people").where("authUid","==",uid).limit(3))]);
     member=m.data();index=i.data();designation=d.data();platform=pa.data();uidMatches=matches.docs.filter(doc=>doc.data().schoolId===schoolId).map(doc=>doc.id);
     if(matches.size!==uidMatches.length)uidMatches=[];
   }
   const graduation=reviewGraduation({schoolId,registrationId,row,person:p,registrations:registrationRows,audits:audits.docs.map(d=>d.data()),testDesignation:designation});
   const blockers=departureBlockers({schoolId,personId,person:p,graduation,member,index,registrations:registrationRows,enrollments:enrollmentRows,applications:applicationRows,designation,platform,uidMatches});
   const evidence=docs=>docs.map(d=>[d.id,rev(d.data()),d.data().status||""]).sort((a,b)=>a[0].localeCompare(b[0]));
   const reviewToken=createHash("sha256").update(JSON.stringify([schoolId,personId,registrationId,rev(row),rev(p),rev(member),rev(index),evidence(regs.docs),evidence(enrs.docs),evidence(apps.docs),evidence(audits.docs)])).digest("hex");
   if(!apply)return {schoolId,personId,registrationId,canApply:blockers.length===0,blockers,reviewToken,membershipStatus:member?.status||"not_linked",currentEnrollment:graduation.currentEnrollment||"unknown"};
   if(blockers.length)deny("failed-precondition",blockers[0]);
   if(input.expectedReviewToken!==reviewToken)deny("failed-precondition","School records changed. Run departure review again.");
   if(uid===ctx.uid)deny("permission-denied","You cannot retire your own School Administrator access.");
   const now=FieldValue.serverTimestamp(),revision=rev(member)+1;
   tx.update(memberRef,{status:"suspended",studentAccessEndReason:"graduation_departure",graduationRegistrationId:registrationId,revision,updatedAt:now,updatedByUid:ctx.uid});
   tx.set(indexRef,{schoolId,status:"suspended",roles:["student"],revision,updatedAt:now});
   tx.create(db.collection(root+"directory_audit").doc(),{schoolId,actorUid:ctx.uid,targetUid:uid,personId,registrationId,action:"student_access_retired_after_graduation",reason,revision,createdAt:now});
   return {schoolId,personId,registrationId,status:"suspended",revision};
 });
}
module.exports={ACTIONS,departureBlockers,eligibleAlumniReturn,alumniDepartureAction};
